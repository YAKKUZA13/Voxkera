import shader from './greedy-quads.wgsl?raw';
import { bufferLayout, createCompute, preflight, STATUS_BYTES } from './gpu-compute.mjs';
import { worstFaceCount } from './unit-faces.mjs';

/** Reuses H32 halo sampling and AO classification. Output remains available to indirect draws on-device. */
export async function createGpuGreedy(device) {
  const classify = await createCompute(device);
  const module = device.createShaderModule({ code: shader, label: 'terrain greedy quads' });
  const layout = device.createBindGroupLayout({
    entries: ['uniform', 'read-only-storage', 'storage', 'storage'].map((type, binding) =>
      ({ binding, visibility: GPUShaderStage.COMPUTE, buffer: { type } })),
  });
  const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [layout] });
  const stages = await Promise.all(['reset', 'merge', 'finish'].map(entryPoint =>
    device.createComputePipelineAsync({ compute: { module, entryPoint }, layout: pipelineLayout })));
  const usage = GPUBufferUsage;
  return {
    allocate(side, capacity = worstFaceCount(side)) {
      if (!Number.isSafeInteger(capacity) || capacity < 0 || capacity > worstFaceCount(side)) {
        throw new RangeError('Invalid quad capacity');
      }
      const quadBytes = Math.max(8, capacity * 8);
      const extraBytes = quadBytes + 16 + STATUS_BYTES;
      const plan = preflight(device, [bufferLayout(side, 0)], extraBytes);
      if (!plan.accepted || quadBytes > Math.min(device.limits.maxStorageBufferBindingSize, device.limits.maxBufferSize)) {
        throw new RangeError('Greedy quad storage exceeds the device budget');
      }
      const base = classify.allocate(side, 0);
      const allocated = [];
      try {
        const buffer = (size, flags) => {
          const resource = device.createBuffer({ size, usage: flags });
          allocated.push(resource);
          return resource;
        };
        const params = buffer(16, usage.UNIFORM | usage.COPY_DST);
        const quads = buffer(quadBytes, usage.STORAGE | usage.COPY_SRC);
        const status = buffer(STATUS_BYTES, usage.STORAGE | usage.INDIRECT | usage.COPY_SRC);
        const bind = device.createBindGroup({ layout, entries: [params, base.resources.masks, quads, status]
          .map((resource, binding) => ({ binding, resource: { buffer: resource } })) });
        const values = Uint32Array.of(side, capacity, 0, 0);
        return {
          quads, status, bytes: plan.total,
          encode(encoder, input, generation) {
            const uploaded = classify.upload(base, input, generation);
            values[2] = generation;
            device.queue.writeBuffer(params, 0, values);
            classify.encode(encoder, base, { fixedOnly: true });
            for (const [index, stage] of stages.entries()) {
              const pass = encoder.beginComputePass();
              pass.setPipeline(stage);
              pass.setBindGroup(0, bind);
              pass.dispatchWorkgroups(index === 1 ? 6 * side : 1);
              pass.end();
            }
            return uploaded + values.byteLength;
          },
          audit(encoder) {
            const readback = device.createBuffer({ size: quadBytes + STATUS_BYTES, usage: usage.COPY_DST | usage.MAP_READ });
            encoder.copyBufferToBuffer(status, 0, readback, 0, STATUS_BYTES);
            encoder.copyBufferToBuffer(quads, 0, readback, STATUS_BYTES, quadBytes);
            return async () => {
              try {
                await readback.mapAsync(GPUMapMode.READ);
                const words = new Uint32Array(readback.getMappedRange());
                return { status: words.slice(0, STATUS_BYTES / 4),
                  quads: words.slice(STATUS_BYTES / 4, STATUS_BYTES / 4 + words[1] * 2) };
              } finally { readback.destroy(); }
            };
          },
          dispose() { base.destroy(); for (const resource of allocated) resource.destroy(); },
        };
      } catch (error) {
        base.destroy();
        for (const resource of allocated) resource.destroy();
        throw error;
      }
    },
  };
}
