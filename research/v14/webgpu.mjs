import shader from './terrain.wgsl?raw';

const names = ['heightfield', 'exposure', 'geometry'];

export async function createWebGpu(canvas, side, resident) {
  const start = performance.now();
  const adapter = await navigator.gpu?.requestAdapter();
  if (!adapter) return null;
  const gotAdapter = performance.now();
  const device = await adapter.requestDevice();
  const gotDevice = performance.now();
  const errors = [];
  device.addEventListener('uncapturederror', event => errors.push(event.error.message));
  let loss;
  const lost = device.lost.then(info => {
    loss = info.reason;
    return { reason: info.reason, message: info.message };
  });
  const { queue } = device;
  const resources = [];
  const create = (label, size, usage) => {
    const buffer = device.createBuffer({ label, size, usage });
    resources.push(buffer);
    return buffer;
  };

  device.pushErrorScope('validation');
  try {
    const { UNIFORM, STORAGE, VERTEX, COPY_SRC, COPY_DST, MAP_READ } = GPUBufferUsage;
    const parameters = create('terrain params', 16, UNIFORM | COPY_DST);
    const heights = create('terrain heights', side * side * 4, STORAGE | COPY_SRC);
    const masks = create('terrain exposure masks', heights.size, STORAGE | COPY_SRC);
    const vertices = create('terrain vertices', heights.size * 24, STORAGE | VERTEX | COPY_SRC);
    const readback = resident ? null : create('vertex staging', vertices.size, MAP_READ | COPY_DST);
    const code = device.createShaderModule({ code: shader, label: 'V14 terrain' });
    const format = navigator.gpu.getPreferredCanvasFormat();
    const context = resident ? canvas.getContext('webgpu') : null;
    if (context) {
      context.configure({ device, format, alphaMode: 'opaque', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
      canvas.hidden = false;
    }

    const compute = await Promise.all(names.map(entryPoint => device.createComputePipelineAsync({
      layout: 'auto', compute: { module: code, entryPoint },
    })));
    const render = resident && await device.createRenderPipelineAsync({
      layout: 'auto', vertex: {
        module: code, entryPoint: 'vertexMain',
        buffers: [{ arrayStride: 16, attributes: [{ shaderLocation: 0, offset: 0, format: 'uint32x4' }] }],
      },
      fragment: { module: code, entryPoint: 'fragmentMain', targets: [{ format }] },
      primitive: { topology: 'triangle-list' },
    });
    const makeGroup = (pipeline, bindings) => device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: bindings.map(([binding, buffer]) => ({ binding, resource: { buffer } })),
    });
    const groups = compute.map((pipeline, index) => makeGroup(pipeline, [
      [0, parameters], [1, heights], ...(index >= 1 ? [[2, masks]] : []), ...(index >= 2 ? [[3, vertices]] : []),
    ]));
    const renderGroup = render && makeGroup(render, [[0, parameters]]);
    const compilation = await code.getCompilationInfo();
    const validation = await device.popErrorScope();
    const problems = compilation.messages.filter(message => message.type === 'error').map(message => message.message);
    if (validation || problems.length) throw new Error([validation?.message, ...problems].filter(Boolean).join('\n'));
    const setup = { adapterMs: gotAdapter - start, deviceMs: gotDevice - gotAdapter, pipelineMs: performance.now() - gotDevice };
    const detail = Object.fromEntries(['vendor', 'architecture', 'device', 'description', 'isFallbackAdapter']
      .map(key => [key, adapter.info[key]]));
    const workgroups = Math.ceil(side * side / 64), params = new Uint32Array([side, 0, 0, 0]);

    function encode(seed, audit = null) {
      if (loss) throw new Error(`WebGPU device lost: ${loss}`);
      const start = performance.now();
      params[1] = seed;
      queue.writeBuffer(parameters, 0, params);
      const written = performance.now();
      const encoder = device.createCommandEncoder();
      const computeStart = performance.now();
      for (let i = 0; i < compute.length; i++) {
        const pass = encoder.beginComputePass();
        pass.setPipeline(compute[i]);
        pass.setBindGroup(0, groups[i]);
        pass.dispatchWorkgroups(workgroups);
        pass.end();
      }
      const computed = performance.now();
      if (resident) {
        const target = context.getCurrentTexture();
        const pass = encoder.beginRenderPass({ colorAttachments: [{
          view: target.createView(), clearValue: { r: 0, g: 0, b: 0, a: 1 }, loadOp: 'clear', storeOp: 'store',
        }] });
        pass.setPipeline(render);
        pass.setBindGroup(0, renderGroup);
        pass.setVertexBuffer(0, vertices);
        pass.draw(side * side * 6);
        pass.end();
        if (audit) encoder.copyTextureToBuffer({ texture: target },
          { buffer: audit.pixels, bytesPerRow: canvas.width * 4 }, [canvas.width, canvas.height]);
      } else {
        encoder.copyBufferToBuffer(vertices, 0, readback, 0, vertices.size);
      }
      if (audit) {
        encoder.copyBufferToBuffer(heights, 0, audit.heights, 0, heights.size);
        encoder.copyBufferToBuffer(masks, 0, audit.masks, 0, masks.size);
        if (resident) encoder.copyBufferToBuffer(vertices, 0, audit.vertices, 0, vertices.size);
      }
      const encoded = performance.now();
      queue.submit([encoder.finish()]);
      return { writeMs: written - start, computeEncodeMs: computed - computeStart, outputEncodeMs: encoded - computed,
        submitMs: performance.now() - encoded };
    }

    async function read(buffer, Type) {
      const start = performance.now();
      await buffer.mapAsync(GPUMapMode.READ);
      const mapped = performance.now();
      try {
        const data = new Type(buffer.getMappedRange()).slice();
        return { data, mapWaitMs: mapped - start, cpuCopyMs: performance.now() - mapped };
      } finally { buffer.unmap(); }
    }

    async function audit(seed) {
      const staging = (label, size) => device.createBuffer({ label, size, usage: MAP_READ | COPY_DST });
      const buffers = { heights: staging('height audit', heights.size), masks: staging('mask audit', masks.size),
        vertices: resident ? staging('vertex audit', vertices.size) : readback,
        pixels: resident ? staging('pixel audit', canvas.width * canvas.height * 4) : null };
      try {
        encode(seed, buffers);
        const reads = await Promise.all([read(buffers.heights, Uint32Array), read(buffers.masks, Uint32Array),
          read(buffers.vertices, Uint32Array), buffers.pixels ? read(buffers.pixels, Uint8Array) : null]);
        const pixels = reads[3]?.data;
        if (pixels && format === 'bgra8unorm') {
          for (let offset = 0; offset < pixels.length; offset += 4) [pixels[offset], pixels[offset + 2]] = [pixels[offset + 2], pixels[offset]];
        }
        return { heights: reads[0].data, masks: reads[1].data, vertices: reads[2].data, pixels };
      } finally {
        for (const buffer of Object.values(buffers)) if (buffer && buffer !== readback) buffer.destroy();
      }
    }

    return { device, lost, setup, detail, errors, bufferBytes: resources.reduce((sum, buffer) => sum + buffer.size, 0),
      stageBytes: { params: parameters.size, heights: heights.size, masks: masks.size, vertices: vertices.size, staging: readback?.size ?? 0 },
      encode, audit, readVertices: () => read(readback, Uint32Array),
      async finish() {
        const start = performance.now();
        await queue.onSubmittedWorkDone();
        if (loss) throw new Error(`WebGPU device lost: ${loss}`);
        return { fenceWaitMs: performance.now() - start };
      },
      dispose() {
        context?.unconfigure();
        canvas.hidden = true;
        for (const resource of resources) resource.destroy();
        device.destroy();
      },
    };
  } catch (error) {
    for (const buffer of resources) buffer.destroy();
    device.destroy();
    throw error;
  }
}
