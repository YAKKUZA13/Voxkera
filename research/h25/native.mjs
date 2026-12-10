import computeSource from './compute.wgsl?raw';
import drawSource from './draw.wgsl?raw';
import animationSource from './animate.wgsl?raw';
import { createCpuCull, generationLatch } from './visibility.mjs';
import { materialColor, proxyGeometry } from './fixture.mjs';
import { createResidentTerrain } from './resident-terrain.mjs';

const now = () => performance.now();
const align = (n, to) => Math.ceil(n / to) * to;
const argBytes = 20;
const sphereBytes = 32;

export async function makeNative(canvas, world, mode, workload) {
  const started = now();
  const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) return { outcome: 'unsupported', reason: 'No WebGPU adapter' };
  const acquiredAt = now();
  const timestampsSupported = adapter.features.has('timestamp-query');
  const requiredFeatures = timestampsSupported && workload.profile ? ['timestamp-query'] : [];
  const device = await adapter.requestDevice({ requiredFeatures });
  const deviceAt = now();
  const memory = {}, buffers = [], textures = [], errors = [];
  const generation = generationLatch();
  let context, terrain, loss = null, disposed = false;
  const lost = device.lost.then(info => {
    loss = { reason: info.reason, message: info.message };
    generation.close();
    return loss;
  });
  device.addEventListener('uncapturederror', event => errors.push(event.error.message));
  const usage = GPUBufferUsage;
  const allocator = (label, length, flags) => {
    const size = align(Math.max(4, length), 4);
    if (size > device.limits.maxBufferSize ||
        flags & usage.STORAGE && size > device.limits.maxStorageBufferBindingSize) throw new RangeError(label + ' exceeds device buffer limit');
    const buffer = device.createBuffer({ label, size, usage: flags });
    memory[label] = size;
    buffers.push(buffer);
    return buffer;
  };

  function close() {
    if (disposed) return;
    disposed = true;
    generation.close();
    context?.unconfigure();
    terrain?.dispose();
    for (const buffer of buffers) buffer.destroy();
    for (const texture of textures) texture.destroy();
    device.destroy();
  }

  try {
    const count = world.ids.length, groups = world.groups.length;
    const slots = world.visibleSlots ?? count;
    const compute = mode !== 'cpu';
    const resident = mode === 'resident';
    const rendererIDs = allocator('render-visible-indices', slots * 4, usage.STORAGE | usage.COPY_DST |
      (resident ? usage.COPY_SRC : 0));
    const gpuMotion = resident && workload.gpuMotion;
    const matrices = allocator('transforms', count * 64, usage.STORAGE | usage.COPY_DST |
      (workload.audit && world.articulation ? usage.COPY_SRC : 0));
    const renderUniform = allocator('render-uniform', 80, usage.UNIFORM | usage.COPY_DST);
    const stride = align(32, device.limits.minUniformBufferOffsetAlignment);
    const uniforms = allocator('group-render-uniform', stride * groups, usage.UNIFORM | usage.COPY_DST);
    const groupData = new ArrayBuffer(stride * groups);
    const groupInt = new Uint32Array(groupData);
    const groupFloat = new Float32Array(groupData);
    const geometry = new Map();
    for (const { geometryId } of world.groups) {
      if (geometry.has(geometryId)) continue;
      const { positions, indices } = (workload.geometry ?? proxyGeometry)(geometryId);
      if (!(positions instanceof Float32Array) || !(indices instanceof Uint32Array) || positions.length % 3 ||
        positions.some(value => !Number.isFinite(value)) ||
        indices.some(index => index >= positions.length / 3)) {
        throw new RangeError('Invalid native geometry packet');
      }
      geometry.set(geometryId, { positions, indices, indexCount: indices.length });
    }
    const compactVertices = workload.compactGeometry && typeof Math.f16round === 'function' &&
      typeof DataView.prototype.setFloat16 === 'function' &&
      [...geometry.values()].every(({ positions }) => positions.every(value => Math.f16round(value) === value));
    let vertexBytes = 0, indexBytes = 0;
    for (const range of geometry.values()) {
      if (compactVertices) {
        const packed = new DataView(new ArrayBuffer(range.positions.length / 3 * 8));
        range.positions.forEach((value, i) => packed.setFloat16(Math.floor(i / 3) * 8 + (i % 3) * 2, value, true));
        range.positions = packed;
      }
      const shortIndices = workload.compactGeometry && range.positions.byteLength / (compactVertices ? 8 : 12) <= 65536;
      if (shortIndices) {
        const indices = new Uint16Array(align(range.indexCount, 2));
        indices.set(range.indices);
        range.indices = indices;
      }
      range.vertexOffset = vertexBytes;
      range.indexOffset = indexBytes;
      range.vertexBytes = range.positions.byteLength;
      range.indexBytes = range.indices.byteLength;
      range.indexFormat = shortIndices ? 'uint16' : 'uint32';
      vertexBytes += range.vertexBytes;
      indexBytes += range.indexBytes;
    }
    const vertexArena = allocator('geometry-vertex-arena', vertexBytes, usage.VERTEX | usage.COPY_DST);
    const indexArena = allocator('geometry-index-arena', indexBytes, usage.INDEX | usage.COPY_DST);
    for (const range of geometry.values()) {
      if (range.vertexBytes) device.queue.writeBuffer(vertexArena, range.vertexOffset, range.positions);
      if (range.indexBytes) device.queue.writeBuffer(indexArena, range.indexOffset, range.indices);
      delete range.positions;
      delete range.indices;
    }
    for (const group of world.groups) {
      groupInt[group.id * stride / 4] = resident ? group.start : 0;
      groupFloat.set((workload.material ?? materialColor)(group.materialId), group.id * stride / 4 + 4);
    }
    device.queue.writeBuffer(matrices, 0, world.matrices);
    device.queue.writeBuffer(uniforms, 0, groupData);
    const depth = device.createTexture({
      label: 'depth', size: [canvas.width, canvas.height], format: 'depth24plus', usage: GPUTextureUsage.RENDER_ATTACHMENT,
    });
    textures.push(depth);
    const depthView = depth.createView();
    memory.depthEstimate = canvas.width * canvas.height * 4;
    context = canvas.getContext('webgpu');
    if (!context) throw new Error('Canvas WebGPU context unavailable');
    const format = navigator.gpu.getPreferredCanvasFormat();
    context.configure({ device, format, alphaMode: 'opaque' });
    if (workload.terrain) {
      terrain = await createResidentTerrain(device, format, renderUniform);
      terrain.stage(workload.terrain);
    }
    const diagnosticTexture = workload.audit ? device.createTexture({
      label: 'diagnostic raster target', size: [canvas.width, canvas.height], format,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
    }) : null;
    if (diagnosticTexture) textures.push(diagnosticTexture);
    const bytesPerRow = align(canvas.width * 4, 256);
    const pixels = diagnosticTexture ? allocator('diagnostic-raster-readback', bytesPerRow * canvas.height,
      usage.MAP_READ | usage.COPY_DST) : null;

    device.pushErrorScope('validation');
    const module = device.createShaderModule({ code: drawSource });
    const depthCompare = 'less-equal';
    const pipeline = await device.createRenderPipelineAsync({
      layout: 'auto',
      vertex: { module, entryPoint: compactVertices ? 'drawCompactVertex' : 'drawVertex',
        buffers: [{ arrayStride: compactVertices ? 8 : 12, attributes: [{ shaderLocation: 0, offset: 0,
          format: compactVertices ? 'float16x4' : 'float32x3' }] }] },
      fragment: { module, entryPoint: 'drawFragment', targets: [{ format }] },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: true, depthCompare },
    });
    const marker = await device.createRenderPipelineAsync({
      layout: 'auto', vertex: { module, entryPoint: 'markerVertex' },
      fragment: { module, entryPoint: 'markerFragment', targets: [{ format }] },
      depthStencil: { format: 'depth24plus', depthWriteEnabled: false, depthCompare: 'always' },
    });
    const entry = (binding, buffer, offset = 0, size) => ({ binding, resource: { buffer, offset, ...(size && { size }) } });
    const sceneBind = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0),
      entries: [entry(0, renderUniform), entry(1, matrices), entry(2, rendererIDs)] });
    const groupBinds = world.groups.map(group => device.createBindGroup({
      layout: pipeline.getBindGroupLayout(1), entries: [entry(0, uniforms, stride * group.id, 32)],
    }));

    let args, visibleGPU, boundGPU, groupGPU, overflow, stage, scope, reset, compact, computeBind;
    let animate, animationBind, animationFrame, animationReadback;
    const animationParams = new ArrayBuffer(16);
    const animationFloats = new Float32Array(animationParams);
    const animationInts = new Uint32Array(animationParams);
    const templateArgs = new Uint32Array(groups * 5);
    const groupShape = new Uint32Array(groups * 4);
    const normalCaps = world.groups.map(group => group.capacity ?? group.count);
    const capacities = normalCaps.map((size, id) => workload.capacityTest && id === 0 ? Math.max(0, Math.min(7, size - 1)) : size);
    for (const group of world.groups) {
      templateArgs[group.id * 5] = geometry.get(group.geometryId).indexCount;
      groupShape.set([group.start, capacities[group.id], group.count, group.distantGroup === undefined ? 0 : group.distantGroup + 1], group.id * 4);
    }
    const boundsPacket = new ArrayBuffer(compute ? count * sphereBytes : 0);
    const boundFloat = new Float32Array(boundsPacket);
    const boundInt = new Uint32Array(boundsPacket);
    function fillBounds(rows) {
      for (let row = 0; row < rows; row++) {
        const b = row * 4, w = row * 8;
        boundFloat[w] = world.bounds[b];
        boundFloat[w + 1] = world.bounds[b + 1];
        boundFloat[w + 2] = world.bounds[b + 2];
        boundFloat[w + 3] = world.bounds[b + 3];
        boundInt[w + 4] = world.groupByRow[row];
        boundInt[w + 5] = world.live[row];
      }
    }

    const readbackLength = slots * 4 + groups * argBytes + 4;
    if (compute) {
      if (Math.ceil(count / 64) > device.limits.maxComputeWorkgroupsPerDimension) throw new RangeError('Compaction dispatch exceeds limits');
      scope = allocator('cull-uniform', 128, usage.UNIFORM | usage.COPY_DST);
      boundGPU = allocator('sphere-bounds', count * sphereBytes, usage.STORAGE | usage.COPY_DST);
      groupGPU = allocator('cull-groups', groups * 16, usage.STORAGE | usage.COPY_DST);
      args = allocator('indirect-arguments', groups * argBytes, usage.STORAGE | usage.INDIRECT | usage.COPY_DST | usage.COPY_SRC);
      visibleGPU = resident ? rendererIDs : allocator('compute-visible-indices', slots * 4, usage.STORAGE | usage.COPY_SRC);
      overflow = allocator('overflow-counter', 4, usage.STORAGE | usage.COPY_SRC);
      if (!resident || workload.audit) stage = allocator(resident ? 'diagnostic-visibility-readback' : 'visible-list-readback',
        readbackLength, usage.COPY_DST | usage.MAP_READ);
      fillBounds(count);
      device.queue.writeBuffer(boundGPU, 0, boundsPacket);
      device.queue.writeBuffer(groupGPU, 0, groupShape);
      device.queue.writeBuffer(args, 0, templateArgs);

      const culler = device.createShaderModule({ code: computeSource });
      const computeLayout = device.createBindGroupLayout({
        entries: ['uniform', 'read-only-storage', 'read-only-storage', 'storage', 'storage', 'storage']
          .map((type, binding) => ({ binding, visibility: GPUShaderStage.COMPUTE, buffer: { type } })),
      });
      const layout = device.createPipelineLayout({ bindGroupLayouts: [computeLayout] });
      [reset, compact] = await Promise.all(['reset', 'compact'].map(entryPoint => device.createComputePipelineAsync({
        layout, compute: { module: culler, entryPoint },
      })));
      computeBind = device.createBindGroup({ layout: computeLayout,
        entries: [scope, boundGPU, groupGPU, args, visibleGPU, overflow].map((buffer, i) => entry(i, buffer)) });
      if (gpuMotion) {
        if (world.span !== 0) throw new RangeError('GPU motion requires an immutable base instance table');
        const baseTransforms = allocator('base-transforms', count * 64, usage.STORAGE | usage.COPY_DST);
        const baseBounds = allocator('base-bounds', count * sphereBytes, usage.STORAGE | usage.COPY_DST);
        const parents = allocator('animation-parents', world.articulation ? count * 4 : 4, usage.STORAGE | usage.COPY_DST);
        const joints = allocator('animation-joints', world.articulation ? count * 16 : 16, usage.STORAGE | usage.COPY_DST);
        animationFrame = allocator('animation-frame', 16, usage.UNIFORM | usage.COPY_DST);
        device.queue.writeBuffer(baseTransforms, 0, world.matrices);
        device.queue.writeBuffer(baseBounds, 0, boundsPacket);
        animationInts[1] = count;
        animationFloats[2] = workload.gpuMotion.amplitude;
        if (world.articulation) {
          animationInts[3] = 1;
          device.queue.writeBuffer(parents, 0, world.articulation.parents);
          device.queue.writeBuffer(joints, 0, world.articulation.joints);
          if (workload.audit) animationReadback = allocator('diagnostic-articulation', count * 64, usage.COPY_DST | usage.MAP_READ);
        }
        animate = await device.createComputePipelineAsync({ layout: 'auto',
          compute: { module: device.createShaderModule({ code: animationSource }), entryPoint: 'animate' } });
        animationBind = device.createBindGroup({ layout: animate.getBindGroupLayout(0),
          entries: [animationFrame, baseTransforms, baseBounds, matrices, boundGPU, parents, joints].map((buffer, i) => entry(i, buffer)) });
      }
    }
    const validation = await device.popErrorScope();
    if (validation) throw new Error(validation.message);
    const readyAt = now();

    const cameraPackets = new Float32Array(20);
    const workParams = new Uint32Array(cameraPackets.buffer, 64);
    const cullPacket = new Float32Array(32);
    new Uint32Array(cullPacket.buffer, 96, 4).set([count, groups, 0, 0]);
    cullPacket[31] = workload.lodDistance ?? 0;
    const dense = new Uint32Array(count);
    const offsets = new Uint32Array(groups);
    const cpuCull = createCpuCull(world, world.chunks);
    const timerSet = requiredFeatures.length ? device.createQuerySet({ type: 'timestamp', count: 6 }) : null;
    const timerResolve = timerSet ? allocator('timestamp-resolve', 48, usage.QUERY_RESOLVE | usage.COPY_SRC) : null;
    const timerRead = timerSet ? allocator('diagnostic-timestamp-readback', 48, usage.COPY_DST | usage.MAP_READ) : null;

    function timestamps(start, end) {
      return timerSet ? { querySet: timerSet, beginningOfPassWriteIndex: start, endOfPassWriteIndex: end } : undefined;
    }

    function encodeCompute(encoder) {
      if (animate) {
        const animation = encoder.beginComputePass({ label: 'update resident transforms and culling bounds' });
        animation.setPipeline(animate);
        animation.setBindGroup(0, animationBind);
        animation.dispatchWorkgroups(Math.ceil(count / 64));
        animation.end();
      }
      const clear = encoder.beginComputePass({ label: 'reset draw counts', timestampWrites: timestamps(0, 1) });
      clear.setPipeline(reset);
      clear.setBindGroup(0, computeBind);
      clear.dispatchWorkgroups(Math.ceil(groups / 64));
      clear.end();
      const pass = encoder.beginComputePass({ label: 'compact in GPU group spans', timestampWrites: timestamps(2, 3) });
      pass.setPipeline(compact);
      pass.setBindGroup(0, computeBind);
      pass.dispatchWorkgroups(Math.ceil(count / 64));
      pass.end();
    }

    function encodeCopy(encoder) {
      encoder.copyBufferToBuffer(visibleGPU, 0, stage, 0, slots * 4);
      encoder.copyBufferToBuffer(args, 0, stage, slots * 4, groups * argBytes);
      encoder.copyBufferToBuffer(overflow, 0, stage, slots * 4 + groups * argBytes, 4);
    }

    async function readVisibility() {
      const requestedAt = now();
      await stage.mapAsync(GPUMapMode.READ);
      const mapWaitMs = now() - requestedAt;
      try {
        const words = new Uint32Array(stage.getMappedRange());
        const indices = words.slice(0, slots);
        const argumentsWords = words.slice(slots, -1);
        const counts = Uint32Array.from(world.groups, group => argumentsWords[group.id * 5 + 1]);
        for (const group of world.groups) {
          const index = group.id * 5;
          if (counts[group.id] > capacities[group.id] || argumentsWords[index] !== templateArgs[index] ||
              argumentsWords[index + 2] !== 0 || argumentsWords[index + 3] !== 0 || argumentsWords[index + 4] !== 0) {
            throw new RangeError('Invalid indirect draw argument');
          }
        }
        return { indices, counts, argumentsWords, overflow: words.at(-1), capacities, mapWaitMs };
      } finally { stage.unmap(); }
    }

    function uploadDense(visibility) {
      let length = 0;
      for (const group of world.groups) {
        const amount = visibility.counts[group.id];
        offsets[group.id] = length;
        dense.set(visibility.indices.subarray(group.start, group.start + amount), length);
        length += amount;
      }
      if (length) device.queue.writeBuffer(rendererIDs, 0, dense, 0, length);
      return length;
    }

    async function frame(camera, options = {}) {
      if (loss || disposed) throw new Error('WebGPU visibility device unavailable');
      const token = generation.next();
      const start = now();
      let stageReadMs = null, mapWaitMs = null, readbackHostMs = null, stageReadBytes = 0, visibility = null, cpuCullMs = null;
      let compacted = 0, uploadBytes = 80, computeEncodeMs = null, computeSubmitMs = null, submissions = 0;
      cameraPackets.set(camera.matrix);
      workParams[0] = workload.gpuStress ?? 0;
      device.queue.writeBuffer(renderUniform, 0, cameraPackets);
      if (animate) {
        animationFloats[0] = options.seconds ?? 0;
        device.queue.writeBuffer(animationFrame, 0, animationParams);
        uploadBytes += animationParams.byteLength;
      }
      if (world.span) {
        device.queue.writeBuffer(matrices, 0, world.matrices, 0, world.span * 16);
        uploadBytes += world.span * 64;
        if (compute) {
          fillBounds(world.span);
          device.queue.writeBuffer(boundGPU, 0, boundsPacket, 0, world.span * sphereBytes);
          uploadBytes += world.span * sphereBytes;
        }
      }
      let encoder;
      if (compute) {
        const uploadAt = now();
        cullPacket.set(camera.planes);
        if (workload.lodDistance) cullPacket.set(camera.eye, 28);
        device.queue.writeBuffer(scope, 0, cullPacket);
        uploadBytes += cullPacket.byteLength;
        encoder = device.createCommandEncoder();
        encodeCompute(encoder);
        if (!resident) encodeCopy(encoder);
        computeEncodeMs = now() - uploadAt;
        if (!resident) {
          const submittedAt = now();
          device.queue.submit([encoder.finish()]);
          computeSubmitMs = now() - submittedAt;
          submissions++;
          const readAt = now();
          if (options.beforeRead) options.beforeRead();
          visibility = await readVisibility();
          stageReadMs = now() - readAt;
          mapWaitMs = visibility.mapWaitMs;
          readbackHostMs = Math.max(0, stageReadMs - mapWaitMs);
          stageReadBytes = readbackLength;
          if (!generation.current(token)) return { discarded: true, stageReadMs, stageReadBytes };
          if (visibility.overflow) throw new Error('Compaction overflow before direct draw');
          encoder = undefined;
        }
      } else {
        const cullStart = now();
        visibility = cpuCull(camera.planes);
        cpuCullMs = now() - cullStart;
      }
      const packStart = now();
      if (visibility) {
        compacted = uploadDense(visibility);
        uploadBytes += compacted * 4;
      }
      const packUploadMs = visibility ? now() - packStart : null;
      const renderStart = now();
      encoder ??= device.createCommandEncoder();
      const terrainPreparation = terrain?.prepare(encoder);
      uploadBytes += terrainPreparation?.uploaded ?? 0;
      const target = options.audit ? diagnosticTexture : context.getCurrentTexture();
      const pass = encoder.beginRenderPass({
        colorAttachments: [{ view: target.createView(), loadOp: 'clear', storeOp: 'store',
          clearValue: { r: .025, g: .033, b: .05, a: 1 } }],
        depthStencilAttachment: { view: depthView, depthLoadOp: 'clear', depthStoreOp: 'discard', depthClearValue: 1 },
        timestampWrites: timestamps(4, 5),
      });
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, sceneBind);
      let drawCalls = 0;
      for (const group of world.groups) {
        const amount = visibility?.counts[group.id];
        if (!resident && amount === 0) continue;
        const mesh = geometry.get(group.geometryId);
        if (!mesh.indexCount) continue;
        pass.setVertexBuffer(0, vertexArena, mesh.vertexOffset, mesh.vertexBytes);
        pass.setIndexBuffer(indexArena, mesh.indexFormat, mesh.indexOffset, mesh.indexBytes);
        pass.setBindGroup(1, groupBinds[group.id]);
        if (resident) pass.drawIndexedIndirect(args, group.id * argBytes);
        else pass.drawIndexed(mesh.indexCount, amount, 0, 0, offsets[group.id]);
        drawCalls++;
      }
      const terrainDraws = terrain?.draw(pass) ?? 0;
      pass.setPipeline(marker);
      pass.setViewport(options.marker ? 28 : 10, 10, 8, 8, 0, 1);
      pass.draw(3);
      pass.end();
      if (options.audit) {
        encoder.copyTextureToBuffer({ texture: target }, { buffer: pixels, bytesPerRow }, [canvas.width, canvas.height]);
        if (resident) encodeCopy(encoder);
        if (animationReadback) encoder.copyBufferToBuffer(matrices, 0, animationReadback, 0, count * 64);
      }
      if (timerSet) {
        const from = compute ? 0 : 4;
        encoder.resolveQuerySet(timerSet, from, 6 - from, timerResolve, 0);
        encoder.copyBufferToBuffer(timerResolve, 0, timerRead, 0, (6 - from) * 8);
      }
      const renderEncodedAt = now();
      const publish = generation.current(token);
      if (!publish) return { discarded: true, stageReadMs, stageReadBytes };
      device.queue.submit([encoder.finish()]);
      submissions++;
      const submitAt = now();
      const fence = device.queue.onSubmittedWorkDone().then(() => ({ doneAt: now(), valid: generation.current(token) }),
        error => ({ doneAt: now(), valid: false, error: String(error) }));
      const timed = {
        token, enteredAt: start, submitAt, renderEncodeMs: renderEncodedAt - renderStart, renderSubmitMs: submitAt - renderEncodedAt,
        wallToSubmitMs: submitAt - start, cpuWorkMs: submitAt - start - (mapWaitMs ?? 0),
        cpuCullMs, computeEncodeMs, computeSubmitMs, packUploadMs, stageReadMs, mapWaitMs, readbackHostMs, submissions, uploadBytes,
        readbackBytes: stageReadBytes, drawCalls: drawCalls + terrainDraws, terrainDraws,
        indirectDrawCalls: (resident ? drawCalls : 0) + terrainDraws,
        dispatches: (animate ? 3 : compute ? 2 : 0) + (terrainPreparation?.dispatches ?? 0),
        visibleCount: resident ? null : compacted, tested: visibility?.tested ?? null, skipped: visibility?.skipped ?? null,
      };
      if (options.audit) {
        if (resident) visibility = await readVisibility();
        await pixels.mapAsync(GPUMapMode.READ);
        try {
          const rgba = new Uint8Array(pixels.getMappedRange());
          const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', rgba));
          timed.pixelHash = Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('');
        } finally { pixels.unmap(); }
        timed.auditVisibility = visibility;
        if (animationReadback) {
          await animationReadback.mapAsync(GPUMapMode.READ);
          try { timed.auditTransforms = new Float32Array(animationReadback.getMappedRange()).slice(); }
          finally { animationReadback.unmap(); }
        }
      }
      if (timerSet) {
        await timerRead.mapAsync(GPUMapMode.READ);
        try {
          const ticks = new BigUint64Array(timerRead.getMappedRange());
          const ms = (start, end) => Number(ticks[end] - ticks[start]) / 1e6;
          timed.gpuMs = compute ? { reset: ms(0, 1), compaction: ms(2, 3), render: ms(4, 5) } : { render: ms(0, 1) };
        } finally { timerRead.unmap(); }
      }
      return { timed, fence };
    }

    const identity = Object.fromEntries(['vendor', 'architecture', 'device', 'description', 'isFallbackAdapter']
      .map(key => [key, adapter.info[key] ?? null]));
    const limits = Object.fromEntries(['maxBufferSize', 'maxStorageBufferBindingSize', 'maxComputeWorkgroupsPerDimension',
      'minUniformBufferOffsetAlignment', 'maxTextureDimension2D'].map(key => [key, device.limits[key]]));
    return { outcome: 'ready', device, lost, frame, close, errors, memory, identity, limits, timestampsSupported,
      stageTerrain(updates) {
        if (!terrain) throw new Error('Resident terrain was not configured');
        terrain.stage(updates);
        memory.terrainBytes = terrain.bytes;
      },
      features: [...adapter.features].sort(), mode, setup: { adapterMs: acquiredAt - started, deviceMs: deviceAt - acquiredAt,
        resourcesAndPipelinesMs: readyAt - deviceAt, totalMs: readyAt - started }, invalidate() { generation.next(); }, };
  } catch (error) {
    close();
    throw error;
  }
}
