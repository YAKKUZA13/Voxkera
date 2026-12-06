import { computeSource } from './compute-wgsl.mjs';
import { voxelCount, worstFaceCount } from './unit-faces.mjs';

export const GROUP_SIZE = 128;
export const STATUS_BYTES = 32;
export const BATCH_BUDGET = 128 * 1024 * 1024;
const PARAM_BYTES = 32;
const align4 = value => Math.ceil(value / 4) * 4;

export function bufferLayout(side, capacity = worstFaceCount(side)) {
  const voxels = voxelCount(side);
  if (!Number.isSafeInteger(capacity) || capacity < 0 || capacity > worstFaceCount(side)) {
    throw new RangeError('Unsupported face capacity');
  }
  const groups = Math.ceil(voxels / GROUP_SIZE);
  const sizes = {
    params: PARAM_BYTES,
    halo: align4((side + 2) ** 3),
    masks: voxels * 8,
    prefixes: voxels * 4,
    blocks: groups * 4,
    faces: Math.max(4, capacity * 4),
    status: STATUS_BYTES,
  };
  return { voxels, groups, capacity, sizes, total: Object.values(sizes).reduce((sum, size) => sum + size, 0) };
}

export function preflight(device, layouts, extraBytes = 0, budget = BATCH_BUDGET) {
  const total = layouts.reduce((sum, layout) => sum + layout.total, extraBytes);
  if (total > budget) return { accepted: false, reason: 'compute-buffer-budget', total };
  const limits = device.limits;
  for (const { sizes, groups } of layouts) {
    if (groups > limits.maxComputeWorkgroupsPerDimension) return { accepted: false, reason: 'dispatch-limit', total };
    for (const [name, size] of Object.entries(sizes)) {
      if (size > limits.maxBufferSize || (name !== 'params' && size > limits.maxStorageBufferBindingSize)) {
        return { accepted: false, reason: `${name}-binding-limit`, total };
      }
    }
  }
  return { accepted: true, reason: null, total };
}

export async function createCompute(device) {
  const begin = performance.now();
  const module = device.createShaderModule({ code: computeSource, label: 'H32 classify/scan/emit' });
  const info = await module.getCompilationInfo();
  const errors = info.messages.filter(message => message.type === 'error');
  if (errors.length) throw new Error(errors.map(message => `${message.lineNum}:${message.linePos} ${message.message}`).join('\n'));
  const compute = GPUShaderStage.COMPUTE;
  const layout = device.createBindGroupLayout({
    entries: ['uniform', 'read-only-storage', ...Array(5).fill('storage')].map((type, binding) => ({
      binding, visibility: compute, buffer: { type },
    })),
  });
  const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [layout] });
  const stages = ['classify', 'scanVoxels', 'scanBlocks', 'emit'];
  const pipelines = await Promise.all(stages.map(entryPoint => device.createComputePipelineAsync({
    label: `H32 ${entryPoint}`, layout: pipelineLayout, compute: { module, entryPoint },
  })));
  const setupMs = performance.now() - begin;

  function allocate(side, capacity = worstFaceCount(side)) {
    const plan = bufferLayout(side, capacity);
    const usage = GPUBufferUsage;
    const bufferUsage = {
      params: usage.UNIFORM | usage.COPY_DST,
      halo: usage.STORAGE | usage.COPY_DST,
      masks: usage.STORAGE | usage.COPY_SRC,
      prefixes: usage.STORAGE,
      blocks: usage.STORAGE,
      faces: usage.STORAGE | usage.COPY_SRC | usage.COPY_DST,
      status: usage.STORAGE | usage.INDIRECT | usage.COPY_SRC,
    };
    const resources = {};
    for (const [name, size] of Object.entries(plan.sizes)) {
      resources[name] = device.createBuffer({ label: `H32 ${name}`, size, usage: bufferUsage[name] });
    }
    const group = device.createBindGroup({
      layout, entries: Object.values(resources).map((buffer, binding) => ({ binding, resource: { buffer } })),
    });
    return {
      side, plan, resources, group,
      destroy() { for (const resource of Object.values(resources)) resource.destroy(); },
    };
  }

  function upload(job, input, generation) {
    if (!Number.isInteger(generation) || generation < 0 || generation > 0xffffffff ||
      input.side !== job.side || input.halo.length !== (input.side + 2) ** 3) throw new RangeError('Invalid dispatch input');
    const { voxels, groups, capacity, sizes } = job.plan;
    const params = new Uint32Array([input.side, voxels, groups, capacity, generation, 0, 0, 0]);
    let halo = input.halo;
    if (halo.byteLength !== sizes.halo) {
      const padded = new Uint8Array(sizes.halo);
      padded.set(halo);
      halo = padded;
    }
    device.queue.writeBuffer(job.resources.params, 0, params);
    device.queue.writeBuffer(job.resources.halo, 0, halo);
    return params.byteLength + halo.byteLength;
  }

  function encode(encoder, job, { fixedOnly = false, timestamp = null } = {}) {
    const passCount = fixedOnly ? 1 : stages.length;
    for (let stage = 0; stage < passCount; stage++) {
      const pass = encoder.beginComputePass({
        label: stages[stage],
        ...(timestamp && {
          timestampWrites: {
            querySet: timestamp.querySet,
            beginningOfPassWriteIndex: timestamp.offset + 2 * stage,
            endOfPassWriteIndex: timestamp.offset + 2 * stage + 1,
          },
        }),
      });
      pass.setPipeline(pipelines[stage]);
      pass.setBindGroup(0, job.group);
      pass.dispatchWorkgroups(stage === 2 ? 1 : job.plan.groups);
      pass.end();
    }
    return passCount;
  }

  return { allocate, upload, encode, setupMs };
}

export function copyReadback(device, encoder, job, names) {
  let bytes = 0;
  const offsets = names.map(name => {
    if (!['masks', 'faces', 'status'].includes(name)) throw new RangeError('Unsupported readback region');
    const record = { name, offset: bytes, length: job.plan.sizes[name] };
    bytes += record.length;
    return record;
  });
  const buffer = device.createBuffer({ label: 'H32 readback', size: bytes, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
  for (const { name, offset, length } of offsets) encoder.copyBufferToBuffer(job.resources[name], 0, buffer, offset, length);
  return {
    bytes,
    async read() {
      await buffer.mapAsync(GPUMapMode.READ);
      const range = buffer.getMappedRange();
      const copy = Object.fromEntries(offsets.map(({ name, offset, length }) => [
        name, new Uint32Array(range.slice(offset, offset + length)),
      ]));
      buffer.unmap();
      return copy;
    },
    destroy() { buffer.destroy(); },
  };
}
