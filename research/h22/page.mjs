const canvas = document.querySelector('#scene');
const shader = /* wgsl */ `
override variant: u32 = 0u;

@vertex fn vertexMain(@builtin(vertex_index) vertex: u32) -> @builtin(position) vec4f {
  let triangles = array(vec2f(-1, -1), vec2f(3, -1), vec2f(-1, 3));
  return vec4f(triangles[vertex], 0, 1);
}

@fragment fn fragmentMain() -> @location(0) vec4f {
  let color = vec3u(variant, 255u - variant, variant ^ 90u);
  return vec4f(vec3f(color) / 255.0, 1);
}
`;

const clock = () => performance.now();
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const auditFormat = 'rgba8unorm';

function descriptor(module, format, variant) {
  return {
    layout: 'auto',
    vertex: { module, entryPoint: 'vertexMain' },
    fragment: { module, entryPoint: 'fragmentMain', constants: { variant }, targets: [{ format }] },
    primitive: { topology: 'triangle-list' },
  };
}

function adapterDetails(adapter) {
  const keys = ['vendor', 'architecture', 'device', 'description', 'isFallbackAdapter'];
  return {
    info: Object.fromEntries(keys.map(key => [key, adapter.info[key] ?? null])),
    features: [...adapter.features].sort(),
    limits: Object.fromEntries(['maxTextureDimension2D', 'maxBufferSize', 'maxBindGroups']
      .map(key => [key, adapter.limits[key]])),
  };
}

window.h22WebGL = () => {
  const gl = document.createElement('canvas').getContext('webgl2');
  if (!gl) return { available: false };
  const extension = gl.getExtension('WEBGL_debug_renderer_info');
  const details = {
    available: true,
    version: gl.getParameter(gl.VERSION),
    unmaskedRenderer: extension ? gl.getParameter(extension.UNMASKED_RENDERER_WEBGL) : null,
    parallelShaderCompile: Boolean(gl.getExtension('KHR_parallel_shader_compile')),
  };
  gl.getExtension('WEBGL_lose_context')?.loseContext();
  return details;
};

function scheduler(compile, { concurrency, reuse }) {
  const ready = new Map();
  const pending = new Map();
  const queue = [];
  const started = [];
  let running = 0;
  let peakRunning = 0;
  let closed = false;
  let stale = 0;
  let deduplicated = 0;
  let cacheHits = 0;

  function pump() {
    while (!closed && queue.length && running < concurrency) {
      const job = queue.shift();
      running++;
      peakRunning = Math.max(peakRunning, running);
      job.startedAt = clock();
      started.push(job);
      async function run() {
        try {
          const pipeline = await compile(job.variant);
          if (closed) throw new Error('stale device generation');
          const result = { pipeline, readyAt: clock(), job };
          if (reuse) ready.set(job.variant, result);
          job.resolve(result);
        } catch (error) {
          if (closed) stale++;
          job.reject(error);
        } finally {
          running--;
          pending.delete(job.variant);
          pump();
        }
      }
      void run();
    }
  }

  return {
    request(variant, demand) {
      if (closed) return Promise.reject(new Error('closed device generation'));
      const cached = ready.get(variant);
      if (cached) {
        cacheHits++;
        return Promise.resolve(cached);
      }
      const existing = pending.get(variant);
      if (existing) {
        deduplicated++;
        if (demand) {
          const queuedIndex = queue.indexOf(existing);
          if (queuedIndex !== -1) queue.unshift(...queue.splice(queuedIndex, 1));
        }
        return existing.promise;
      }
      const job = { variant, origin: demand ? 'demand' : 'prewarm', queuedAt: clock() };
      job.promise = new Promise((resolve, reject) => Object.assign(job, { resolve, reject }));
      pending.set(variant, job);
      if (demand) queue.unshift(job);
      else queue.push(job);
      pump();
      return job.promise;
    },
    close() {
      closed = true;
      ready.clear();
      for (const job of queue.splice(0)) {
        pending.delete(job.variant);
        job.reject(new Error('closed device generation'));
      }
    },
    stats(demanded) {
      return {
        running,
        peakRunning,
        cached: ready.size,
        stale,
        cacheHits,
        deduplicated,
        started: started.length,
        prewarmStarted: started.filter(job => job.origin === 'prewarm').length,
        wastedPrewarm: started.filter(job => job.origin === 'prewarm' && !demanded.has(job.variant)).length,
      };
    },
  };
}

function openPass(encoder, view) {
  return encoder.beginRenderPass({
    colorAttachments: [{ view, clearValue: { r: 0, g: 0, b: 0, a: 1 }, loadOp: 'clear', storeOp: 'store' }],
  });
}

async function auditPixels(device, format, pipelines) {
  const ids = [...pipelines.keys()].sort((a, b) => a - b);
  if (!ids.length) return { checked: 0, mismatches: [] };
  const texture = device.createTexture({
    size: [1, 1], format, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
  });
  const result = device.createBuffer({ size: ids.length * 256, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
  const view = texture.createView();
  try {
    const encoder = device.createCommandEncoder();
    for (const [index, id] of ids.entries()) {
      const pass = openPass(encoder, view);
      pass.setPipeline(pipelines.get(id));
      pass.draw(3);
      pass.end();
      encoder.copyTextureToBuffer({ texture }, { buffer: result, offset: index * 256, bytesPerRow: 256 }, [1, 1]);
    }
    device.queue.submit([encoder.finish()]);
    await result.mapAsync(GPUMapMode.READ);
    const pixels = new Uint8Array(result.getMappedRange());
    const mismatches = [];
    ids.forEach((id, index) => {
      const actual = [...pixels.subarray(index * 256, index * 256 + 4)];
      const rgba = [id, 255 - id, id ^ 90, 255];
      const expected = format === 'bgra8unorm' ? [rgba[2], rgba[1], rgba[0], rgba[3]] : rgba;
      if (!expected.every((byte, position) => byte === actual[position])) mismatches.push({ id, expected, actual });
    });
    return { checked: ids.length, mismatches };
  } finally {
    if (result.mapState === 'mapped') result.unmap();
    result.destroy();
    texture.destroy();
  }
}

function renderLoop(device, context, fallback, size, errors) {
  const columns = Math.ceil(Math.sqrt(size));
  const rows = Math.ceil(size / columns);
  const width = Math.floor(canvas.width / columns);
  const height = Math.floor((canvas.height - 16) / rows);
  const frameSamples = [];
  const inputSamples = [];
  const gpuFences = [];
  const inputsWaiting = [];
  let current = new Map();
  let activePhase = 'startup';
  let previousFrame;
  let marker = 0;
  let request;
  let stopped = false;

  function input(event) {
    if (!event.isTrusted || event.repeat || !['KeyA', 'KeyD'].includes(event.code)) return;
    marker = (marker + (event.code === 'KeyD' ? 1 : 15)) % 16;
    inputsWaiting.push({ phase: activePhase, eventAt: event.timeStamp, handlerAt: clock(), targetMarker: marker });
  }

  function frame(at) {
    if (stopped) return;
    try {
      const started = clock();
      const encoder = device.createCommandEncoder();
      const pass = openPass(encoder, context.getCurrentTexture().createView());
      const firstDraws = [];
      for (const activity of current.values()) {
        const index = activity.variant - 1;
        pass.setViewport((index % columns) * width, Math.floor(index / columns) * height, width, height, 0, 1);
        pass.setPipeline(activity.pipeline ?? fallback);
        pass.draw(3);
        if (activity.pipeline && activity.drawSubmitAt === undefined) firstDraws.push(activity);
      }
      pass.setPipeline(fallback);
      pass.setViewport(marker * 12, canvas.height - 16, 8, 8, 0, 1);
      pass.draw(3);
      pass.end();
      device.queue.submit([encoder.finish()]);
      const submitted = clock();
      for (const activity of firstDraws) activity.drawSubmitAt = submitted;
      const frameInputs = inputsWaiting.splice(0);
      for (const sample of frameInputs) {
        sample.markerSubmitted = marker === sample.targetMarker;
        sample.drawSubmitAt = submitted;
        inputSamples.push(sample);
      }
      if (firstDraws.length || frameInputs.some(sample => sample.markerSubmitted)) {
        gpuFences.push(device.queue.onSubmittedWorkDone().then(() => {
          const completedAt = clock();
          for (const activity of firstDraws) activity.drawCompleteAt = completedAt;
          for (const sample of frameInputs) if (sample.markerSubmitted) sample.drawCompleteAt = completedAt;
        }, error => errors.push(error.message)));
      }
      frameSamples.push({
        phase: activePhase, rafAt: at, intervalMs: previousFrame === undefined ? null : at - previousFrame,
        cpuFrameWorkMs: submitted - started,
      });
      previousFrame = at;
    } catch (error) {
      errors.push(error.message);
      return;
    }
    request = requestAnimationFrame(frame);
  }

  window.addEventListener('keydown', input);
  request = requestAnimationFrame(frame);
  return {
    setPhase(phase) {
      activePhase = phase;
      window.h22Phase = phase;
      current = new Map();
      previousFrame = undefined;
      return current;
    },
    frameSamples,
    inputSamples,
    async stop() {
      stopped = true;
      cancelAnimationFrame(request);
      window.removeEventListener('keydown', input);
      await Promise.all(gpuFences);
    },
  };
}

async function replay(groups, phase, loop, prepare, cadenceMs, dwellMs, errors) {
  const current = loop.setPhase(phase);
  const start = clock();
  const activations = [];
  for (const [step, group] of groups.entries()) {
    await sleep(Math.max(0, start + step * cadenceMs - clock()));
    for (const variant of group) {
      const activity = { variant, scheduledAt: start + step * cadenceMs, requestAt: clock() };
      current.set(variant, activity);
      activations.push(activity);
      void prepare.request(variant, true).then(({ pipeline, readyAt, job }) => {
        activity.pipeline = pipeline;
        activity.pipelineReadyAt = readyAt;
        activity.pipelineAvailableAt = clock();
        activity.compileQueuedAt = job.queuedAt;
        activity.compileStartAt = job.startedAt;
        activity.origin = job.origin;
      }, error => errors.push(error.message));
    }
  }
  const deadline = clock() + 10_000;
  do {
    if (errors.length) break;
    await sleep(20);
  } while (activations.some(activity => activity.drawCompleteAt === undefined) && clock() < deadline);
  if (activations.some(activity => activity.drawCompleteAt === undefined)) errors.push('Timely correct draw missing for at least one activation');
  await sleep(Math.max(0, start + dwellMs - clock()));
  return activations;
}

window.runH22 = async function runH22({ mode, size, scenario, cadenceMs, dwellMs, concurrency }) {
  window.h22Phase = 'setup';
  let device, context, prepare, loop;
  try {
    const requestAdapterAt = clock();
    const adapter = await navigator.gpu?.requestAdapter();
    if (!adapter) return { outcome: 'unsupported', reason: 'No WebGPU adapter' };
    const adapterAt = clock();
    device = await adapter.requestDevice();
    const deviceAt = clock();
    const errors = [];
    device.addEventListener('uncapturederror', event => errors.push(event.error.message));
    const format = navigator.gpu.getPreferredCanvasFormat();
    context = canvas.getContext('webgpu');
    context.configure({ device, format, alphaMode: 'opaque' });
    const module = device.createShaderModule({ code: shader });
    const fallback = await device.createRenderPipelineAsync(descriptor(module, format, 0));
    const bootAt = clock();
    const all = Array.from({ length: size }, (_, i) => i + 1);
    const active = scenario === 'unexpected' && size >= 8 ? all.filter(id => id % 4 !== 0) : all;
    const predicted = all.filter(id => id <= Math.ceil(size / 2));
    const groups = Array.from({ length: Math.min(4, active.length) }, () => []);
    active.forEach((id, i) => groups[Math.floor(i * groups.length / active.length)].push(id));
    const seen = new Set(active);
    prepare = scheduler(id => mode === 'lazy-sync'
      ? device.createRenderPipeline(descriptor(module, format, id))
      : device.createRenderPipelineAsync(descriptor(module, format, id)),
    { concurrency, reuse: mode !== 'lazy-async-uncached' });

    const eager = mode === 'eager-async';
    const prewarm = eager || mode === 'bounded-async' ? all : mode === 'predictive-async' ? predicted : [];
    const jobs = eager ? prewarm.map(id => prepare.request(id, false)) : [];
    await Promise.all(jobs);
    const startupReadyAt = clock();
    loop = renderLoop(device, context, fallback, size, errors);
    const cold = replay(groups, 'cold', loop, prepare, cadenceMs, dwellMs, errors);
    if (!eager) {
      for (const id of prewarm) jobs.push(prepare.request(id, false).catch(error => errors.push(error.message)));
    }
    const coldTimeline = await cold;
    await Promise.all(jobs);
    const warmTimeline = await replay(groups, 'warm', loop, prepare, cadenceMs, dwellMs, errors);
    const stats = prepare.stats(seen);
    await loop.stop();
    const strip = activities => activities.map(({ pipeline, ...timings }) => timings);
    const timings = {
      frameSamples: loop.frameSamples, inputs: loop.inputSamples, cold: strip(coldTimeline), warm: strip(warmTimeline),
    };
    loop = undefined;

    // Audit the actual first-use and repeated pipelines after timing, without
    // including the diagnostic readback in readiness or input latency.
    const verifying = activities => new Map(activities.filter(item => item.pipeline).map(item => [item.variant, item.pipeline]));
    const proof = {
      cold: await auditPixels(device, format, verifying(coldTimeline)),
      warm: await auditPixels(device, format, verifying(warmTimeline)),
    };
    const compilation = await module.getCompilationInfo();
    for (const message of compilation.messages) {
      if (message.type === 'error') errors.push(message.message);
    }
    const passed = Object.values(proof).every(value => !value.mismatches.length && value.checked === active.length) &&
      !errors.length && stats.peakRunning <= concurrency && !stats.running;
    return {
      outcome: passed ? 'completed' : 'failed', adapter: adapterDetails(adapter), format,
      setup: { adapterMs: adapterAt - requestAdapterAt, deviceMs: deviceAt - adapterAt, bootMs: bootAt - deviceAt,
        startupMs: startupReadyAt - requestAdapterAt, extraStartupMs: startupReadyAt - bootAt },
      crossOriginIsolated, pixelRatio: devicePixelRatio, viewport: [innerWidth, innerHeight], workload: { all, active, groups },
      timings, stats, correctness: { passed, reference: 'deterministic variant RGBA', ...proof, errors },
    };
  } finally {
    if (loop) await loop.stop();
    prepare?.close();
    context?.unconfigure();
    device?.destroy();
    window.h22Phase = 'done';
  }
};

window.runH22Lifecycle = async function runH22Lifecycle() {
  const adapter = await navigator.gpu?.requestAdapter();
  if (!adapter) return { outcome: 'unsupported', reason: 'No WebGPU adapter' };
  const old = await adapter.requestDevice();
  const oldModule = old.createShaderModule({ code: shader });
  const scope = scheduler(id => old.createRenderPipelineAsync(descriptor(oldModule, auditFormat, id)),
    { concurrency: 1, reuse: true });
  const sharedA = scope.request(2, false);
  const sharedB = scope.request(2, true);
  const queued = scope.request(3, false);
  const settlements = Promise.allSettled([sharedA, sharedB, queued]);
  scope.close();
  old.destroy();
  const lost = await old.lost;
  const settled = await settlements;
  const postClose = await Promise.allSettled([scope.request(2, true)]);
  const replacementAdapter = await navigator.gpu.requestAdapter();
  if (!replacementAdapter) return { outcome: 'failed', reason: 'Device recreation found no adapter' };
  const replacement = await replacementAdapter.requestDevice();
  try {
    const module = replacement.createShaderModule({ code: shader });
    const invalid = descriptor(module, auditFormat, 2);
    invalid.fragment.entryPoint = 'absent';
    const rejected = await Promise.allSettled([replacement.createRenderPipelineAsync(invalid)]);
    const pipeline = await replacement.createRenderPipelineAsync(descriptor(module, auditFormat, 2));
    const proof = await auditPixels(replacement, auditFormat, new Map([[2, pipeline]]));
    const passed = sharedA === sharedB && settled.every(item => item.status === 'rejected') &&
      postClose[0].status === 'rejected' && rejected[0].status === 'rejected' && proof.mismatches.length === 0;
    return { outcome: passed ? 'completed' : 'failed', lost: { reason: lost.reason, message: lost.message },
      rejected: [...settled, ...postClose, ...rejected].map(item => item.status === 'rejected' ? String(item.reason) : null),
      sameInFlightPromise: sharedA === sharedB, stats: scope.stats(new Set()), proof };
  } finally {
    replacement.destroy();
  }
};
