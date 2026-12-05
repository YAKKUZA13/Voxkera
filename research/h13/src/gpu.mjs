import { DIMENSIONS } from './fixture.mjs';

export async function makeGpu() {
  const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) return { unsupported: 'Browser did not provide a WebGPU adapter' };
  const { vendor, architecture, description, device: adapterId, isFallbackAdapter } = adapter.info;
  const info = { vendor, architecture, description, adapterId, isFallbackAdapter };
  if (isFallbackAdapter || /swiftshader|llvmpipe|software/i.test(`${architecture} ${description}`)) {
    return { unsupported: 'Only a software adapter was available', info };
  }
  const timestampQuery = adapter.features.has('timestamp-query');
  const device = await adapter.requestDevice({ requiredFeatures: timestampQuery ? ['timestamp-query'] : [] });
  const errors = [];
  device.addEventListener('uncapturederror', ({ error }) => errors.push(error.message));
  const response = await fetch(new URL('./spline.wgsl', import.meta.url));
  if (!response.ok) throw new Error('Unable to load H13 shader');
  const module = device.createShaderModule({ code: await response.text() });
  const compilation = await module.getCompilationInfo();
  if (compilation.messages.some(message => message.type === 'error')) {
    throw new Error(compilation.messages.map(message => message.message).join('\n'));
  }
  const pipeline = await device.createComputePipelineAsync({ layout: 'auto', compute: { module, entryPoint: 'solve' } });
  const query = timestampQuery ? device.createQuerySet({ type: 'timestamp', count: 2 }) : null;
  const queryStorage = query ? device.createBuffer({ size: 16, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC }) : null;
  return {
    info: { ...info, timestampQuery, maxComputeWorkgroupsPerDimension: device.limits.maxComputeWorkgroupsPerDimension },
    async prepare(curve, count) {
      const size = count * DIMENSIONS * Float32Array.BYTES_PER_ELEMENT;
      const queryOffset = Math.ceil(size / 8) * 8;
      const stagingSize = query ? queryOffset + 16 : size;
      const meta = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      const knots = device.createBuffer({ size: curve.knots.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
      const control = device.createBuffer({ size: curve.controls.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
      const inputs = device.createBuffer({ size: count * Float32Array.BYTES_PER_ELEMENT,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
      const results = device.createBuffer({ size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
      const staging = device.createBuffer({ size: stagingSize, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
      const group = device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: [meta, knots, control, inputs, results].map((buffer, binding) => ({ binding, resource: { buffer } })),
      });
      const output = new Float32Array(count * DIMENSIONS);
      device.queue.writeBuffer(meta, 0, new Uint32Array([count, curve.degree, curve.controlCount - 1, 0]));
      device.queue.writeBuffer(knots, 0, curve.knots);
      device.queue.writeBuffer(control, 0, curve.controls);
      await device.queue.onSubmittedWorkDone();
      return {
        async step(input) {
          const start = performance.now();
          device.queue.writeBuffer(inputs, 0, input);
          const packed = performance.now();
          const encoder = device.createCommandEncoder();
          const pass = encoder.beginComputePass(query ? { timestampWrites: {
            querySet: query, beginningOfPassWriteIndex: 0, endOfPassWriteIndex: 1,
          } } : {});
          pass.setPipeline(pipeline);
          pass.setBindGroup(0, group);
          pass.dispatchWorkgroups(Math.ceil(count / 64));
          pass.end();
          encoder.copyBufferToBuffer(results, 0, staging, 0, size);
          if (query) {
            encoder.resolveQuerySet(query, 0, 2, queryStorage, 0);
            encoder.copyBufferToBuffer(queryStorage, 0, staging, queryOffset, 16);
          }
          device.queue.submit([encoder.finish()]);
          await staging.mapAsync(GPUMapMode.READ);
          const returned = performance.now();
          let kernelMs = null;
          try {
            const mapped = staging.getMappedRange();
            output.set(new Float32Array(mapped, 0, output.length));
            if (query) {
              const stamps = new BigUint64Array(mapped, queryOffset, 2);
              kernelMs = Number(stamps[1] - stamps[0]) / 1e6;
              if (kernelMs < 0) throw new Error('GPU timestamp order mismatch');
            }
          } finally {
            staging.unmap();
          }
          const end = performance.now();
          if (errors.length) throw new Error(errors.join('\n'));
          return {
            output, totalMs: end - start, uploadMs: packed - start, deliveryMs: returned - packed, readbackMs: end - returned,
            kernelMs, activeWorkers: 0,
          };
        },
        close() { [meta, knots, control, inputs, results, staging].forEach(buffer => buffer.destroy()); },
      };
    },
    close() { query?.destroy(); queryStorage?.destroy(); device.destroy(); },
  };
}
