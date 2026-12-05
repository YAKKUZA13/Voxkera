import { CELLS, hashCell, HASH_START, STRIDE } from './kernel.js';

const shader = `
struct Parameters { version: u32, iterations: u32 };
@group(0) @binding(0) var<uniform> params: Parameters;
@group(0) @binding(1) var<storage, read_write> output: array<u32>;
@compute @workgroup_size(64)
fn compute(@builtin(global_invocation_id) id: vec3<u32>) {
  var x = ((id.x + 1u) * 0x9e3779b9u) ^ ((params.version + 1u) * 0x85ebca6bu);
  for (var s = 0u; s < params.iterations; s++) {
    x ^= x >> 16u;
    x = x * 0x7feb352du + s;
    x ^= x >> 15u;
    x *= 0x846ca68bu;
  }
  output[id.x] = x ^ (x >> 16u);
}
`;

export async function makeGpu() {
  const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) return { unsupported: 'No WebGPU adapter' };
  const { vendor, architecture, device: adapterId, description, isFallbackAdapter } = adapter.info;
  const info = { vendor, architecture, adapterId, description, isFallbackAdapter };
  const device = await adapter.requestDevice();
  const errors = [];
  device.addEventListener('uncapturederror', ({ error }) => errors.push(error.message));
  const module = device.createShaderModule({ code: shader });
  const pipeline = await device.createComputePipelineAsync({ layout: 'auto', compute: { module, entryPoint: 'compute' } });
  const parameters = device.createBuffer({ size: 8, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const size = CELLS * Uint32Array.BYTES_PER_ELEMENT;
  const slots = [0, 1].map(() => {
    const output = device.createBuffer({ size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
    const readback = device.createBuffer({ size, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    const bind = device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: { buffer: parameters } }, { binding: 1, resource: { buffer: output } }],
    });
    return { output, readback, bind };
  });
  const uniforms = new Uint32Array(2);
  return {
    info,
    async step(slot, version, iterations, target) {
      const { output, readback, bind } = slots[slot];
      uniforms[0] = version;
      uniforms[1] = iterations;
      device.queue.writeBuffer(parameters, 0, uniforms);
      const encoder = device.createCommandEncoder();
      const pass = encoder.beginComputePass();
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, bind);
      pass.dispatchWorkgroups(CELLS / 64);
      pass.end();
      encoder.copyBufferToBuffer(output, 0, readback, 0, size);
      device.queue.submit([encoder.finish()]);
      await readback.mapAsync(GPUMapMode.READ);
      const hashes = [HASH_START, HASH_START];
      try {
        const words = new Uint32Array(readback.getMappedRange());
        for (let index = 0; index < CELLS; index++) {
          const value = words[index];
          target[index] = value;
          const lane = index < STRIDE ? 0 : 1;
          hashes[lane] = hashCell(hashes[lane], value);
        }
      } finally {
        readback.unmap();
      }
      if (errors.length) throw new Error(errors.join('\n'));
      return hashes;
    },
    close() { device.destroy(); },
  };
}
