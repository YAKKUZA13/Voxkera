import { meshChunk } from '../../examples/terrain/src/mesh.ts';
import { compareGeometry } from '../h23/voxel-faces.mjs';
import { capacityFixtures, createFixture, editFixture, semanticFixtures, snapshot } from './fixtures.mjs';
import { bufferLayout, createCompute, copyReadback, preflight } from './gpu-compute.mjs';
import { createRenderer } from './gpu-render.mjs';
import { createPublication } from './publication.mjs';
import { classify, compact, decodeGeometry, worstFaceCount } from './unit-faces.mjs';
import { renderFallback } from './webgl-fallback.mjs';
import { makeInputReplay, measure } from './measure-page.mjs';
import { fixedProfile } from './fixed-profile.mjs';

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function same(expected, actual, label) {
  assert(expected.length === actual.length, `${label}: length ${expected.length} != ${actual.length}`);
  const index = expected.findIndex((value, i) => value !== actual[i]);
  assert(index === -1, `${label}: element ${index}, ${expected[index]} != ${actual[index]}`);
}

function fallback(input, reason) {
  const geometry = meshChunk(input).geometry;
  return { ...compareGeometry(input, geometry), webgl2: renderFallback(input, geometry), reason };
}

function apiLimits(limits) {
  return Object.fromEntries([
    'maxBufferSize', 'maxStorageBufferBindingSize', 'maxComputeWorkgroupSizeX', 'maxComputeWorkgroupsPerDimension',
    'maxComputeWorkgroupStorageSize', 'maxStorageBuffersPerShaderStage',
  ].map(name => [name, limits[name]]));
}

async function setup({ width = 384, height = 256, timestamp = false, powerPreference = 'high-performance' } = {}) {
  const started = performance.now();
  const adapter = await navigator.gpu?.requestAdapter({ powerPreference });
  if (!adapter) return null;
  const adapterMs = performance.now() - started;
  const timestampsSupported = adapter.features.has('timestamp-query');
  const requestedTimestamp = timestamp && timestampsSupported;
  const device = await adapter.requestDevice({ requiredFeatures: requestedTimestamp ? ['timestamp-query'] : [] });
  const deviceMs = performance.now() - started - adapterMs;
  const state = { lost: null, errors: [] };
  device.addEventListener('uncapturederror', ({ error }) => state.errors.push(error.message));
  const lost = device.lost.then(info => {
    state.lost = info;
    return info;
  });
  try {
    const compute = await createCompute(device);
    const renderer = await createRenderer(device, { width, height });
    const { vendor, architecture, description, device: adapterDevice, isFallbackAdapter } = adapter.info;
    return {
      device, lost, state, compute, renderer,
      environment: {
        powerPreference, vendor, architecture, description, adapterDevice, isFallbackAdapter,
        adapterLimits: apiLimits(adapter.limits), deviceLimits: apiLimits(device.limits),
        supportedFeatures: [...adapter.features].sort(), requestedTimestamp, width, height,
        adapterMs, deviceMs, computeSetupMs: compute.setupMs, renderSetupMs: renderer.setupMs,
        dpr: devicePixelRatio, userAgent: navigator.userAgent, crossOriginIsolated,
      },
    };
  } catch (error) {
    device.destroy();
    throw error;
  }
}

async function allocateChecked(context, side, capacity) {
  const { device, compute } = context;
  device.pushErrorScope('validation');
  device.pushErrorScope('out-of-memory');
  let job;
  let error;
  try {
    job = compute.allocate(side, capacity);
  } finally {
    const memory = await device.popErrorScope();
    const validation = await device.popErrorScope();
    error = memory ?? validation;
  }
  if (error) {
    job?.destroy();
    throw new Error(`${error.constructor.name}: ${error.message}`);
  }
  return job;
}

async function checkInput(context, { input, generation }, capacity) {
  const { device, compute, renderer } = context;
  const expectedMasks = classify(input);
  const expected = compact(expectedMasks, capacity);
  const job = await allocateChecked(context, input.side, capacity);
  let mapped, bound, pixels;
  try {
    // Sentinel makes the overflow branch prove that no emission was written.
    const poison = new Uint32Array(job.plan.sizes.faces / 4).fill(0xffffffff);
    device.queue.writeBuffer(job.resources.faces, 0, poison);
    compute.upload(job, input, generation);
    const command = device.createCommandEncoder();
    compute.encode(command, job);
    mapped = copyReadback(device, command, job, ['masks', 'status', 'faces']);
    bound = renderer.chunkBinding(input, job.resources.faces, job.resources.status);
    renderer.draw(command, [bound]);
    pixels = renderer.readPixels(command);
    device.queue.submit([command.finish()]);
    const { masks, status, faces } = await mapped.read();
    const residentPixels = await pixels.read();
    same(expectedMasks, masks, 'fixed mask');
    same([6, expected.words.length, 0, 0, expected.count, Number(expected.overflow), generation, capacity], status, 'length and drawIndirect');
    same(expected.words, faces.subarray(0, expected.words.length), 'compact emitted words');
    assert(faces.subarray(expected.words.length).every(word => word === 0xffffffff), 'tail/overflow writes');
    const direct = renderer.compactUpload(input, expected.words);
    try {
      const renderCommand = device.createCommandEncoder();
      renderer.draw(renderCommand, [direct]);
      const directPixels = renderer.readPixels(renderCommand);
      device.queue.submit([renderCommand.finish()]);
      same(await directPixels.read(), residentPixels, 'resident raster');
    } finally {
      direct.destroy();
    }
    if (expected.overflow) {
      const publication = createPublication(context);
      const admitted = publication.admit({ entry: bound, status, generation });
      assert(!admitted && publication.attempts[0].reason === 'face-overflow', 'Bound overflow was published');
      return { count: expected.count, overflow: true, attempts: publication.attempts, fallback: fallback(input, 'shader-face-overflow') };
    }
    const proof = compareGeometry(input, decodeGeometry(input, faces.subarray(0, status[1])));
    return { ...proof, count: expected.count, overflow: false, bytes: mapped.bytes, rasterCompared: residentPixels.length / 4 };
  } finally {
    bound?.destroy();
    mapped?.destroy();
    job.destroy();
  }
}

async function lifecycle(context) {
  const { device, compute, renderer } = context;
  const publication = createPublication(context);
  const { initial, generations, world } = editFixture('seam-8');
  const first = initial.find(packet => packet.id === 0);
  const staleJob = await allocateChecked(context, first.input.side, worstFaceCount(first.input.side));
  // The replay exposes both snapshots, so start a fresh production-world edit after submit.
  const editWorld = createFixture({ terrain: 'mixed', side: 32, batch: 2 });
  const [submitted] = snapshot(editWorld);
  let staleEntry, replacement, replacementEntry, staging;
  try {
    compute.upload(staleJob, submitted.input, submitted.revision);
    staleEntry = renderer.chunkBinding(submitted.input, staleJob.resources.faces, staleJob.resources.status);
    const command = device.createCommandEncoder();
    compute.encode(command, staleJob);
    device.queue.submit([command.finish()]);
    const edit = editWorld.brush([[32, 16, 15]]);
    assert(edit.dirty.includes(submitted.id), 'Halo-only edit must invalidate neighbor');
    await device.queue.onSubmittedWorkDone();
    const stale = publication.admit({ packet: submitted, entry: staleEntry, world: editWorld, generation: submitted.revision });
    const staleCommand = device.createCommandEncoder();
    const staleDraws = publication.draw(staleCommand, [stale]);
    assert(staleDraws === 0 && publication.attempts[0].reason === 'stale-halo', 'Completed stale result reached draw');
    renderer.camera(snapshot(editWorld));
    const [currentPacket] = snapshot(editWorld, [submitted.id]);
    const currentInput = currentPacket.input;
    replacement = await allocateChecked(context, currentInput.side, worstFaceCount(currentInput.side));
    replacementEntry = renderer.chunkBinding(currentInput, replacement.resources.faces, replacement.resources.status);
    compute.upload(replacement, currentInput, editWorld.epoch);
    const update = device.createCommandEncoder();
    compute.encode(update, replacement);
    staging = copyReadback(device, update, replacement, ['status', 'faces']);
    device.queue.submit([update.finish()]);
    const { status, faces } = await staging.read();
    const badStamp = publication.admit({
      packet: currentPacket, entry: replacementEntry, world: editWorld, generation: editWorld.epoch + 1, status,
    });
    assert(!badStamp && publication.attempts.at(-1).reason === 'generation-mismatch', 'Generation mismatch reached draw');
    const admitted = publication.admit({
      packet: currentPacket, entry: replacementEntry, world: editWorld, generation: editWorld.epoch, status,
    });
    const renderCommand = device.createCommandEncoder();
    assert(publication.draw(renderCommand, [admitted]) === 1 && status[1] > 0, 'Current result failed draw');
    device.queue.submit([renderCommand.finish()]);
    await device.queue.onSubmittedWorkDone();
    const current = compareGeometry(currentInput, decodeGeometry(currentInput, faces.subarray(0, status[1])));
    const denied = preflight(device, [bufferLayout(first.input.side)], 0, 8);
    assert(!denied.accepted, 'Preflight accepted oversize allocation');
    device.pushErrorScope('validation');
    const rejectedBuffer = device.createBuffer({ size: device.limits.maxBufferSize + 4, usage: GPUBufferUsage.STORAGE });
    const rejection = await device.popErrorScope();
    rejectedBuffer.destroy();
    assert(rejection?.constructor.name === 'GPUValidationError', 'Invalid GPU allocation was not rejected');
    return {
      publication: { attempts: publication.attempts, drawCalls: publication.drawCalls, staleDraws },
      stale: { dirtyIds: edit.dirty, submittedOwnerRevision: submitted.revision, currentOwnerRevision: editWorld.versions[submitted.id] },
      recovery: current, budgetFallback: fallback(first.input, denied.reason),
      allocationRejection: { error: rejection.message, fallback: fallback(first.input, 'buffer-validation-rejection') },
      h24: { initialChunks: initial.length, editedEpoch: world.epoch, dirtyChunks: generations[0].dirty.length },
    };
  } finally {
    staging?.destroy();
    replacementEntry?.destroy();
    replacement?.destroy();
    staleEntry?.destroy();
    staleJob.destroy();
  }
}

async function controlledLoss(context) {
  const { device, compute, lost, renderer } = context;
  const publication = createPublication(context);
  const { input, generation } = semanticFixtures().find(fixture => fixture.name === 'dense-16');
  const job = await allocateChecked(context, input.side, worstFaceCount(input.side));
  const command = device.createCommandEncoder();
  compute.upload(job, input, generation);
  compute.encode(command, job);
  const staging = copyReadback(device, command, job, ['faces']);
  const entry = renderer.chunkBinding(input, job.resources.faces, job.resources.status);
  device.queue.submit([command.finish()]);
  const reading = staging.read().then(() => 'resolved', error => error.name);
  device.destroy();
  const reason = (await lost).reason;
  const mapOutcome = await reading;
  const admitted = publication.admit({ entry, generation });
  assert(!admitted && publication.attempts[0].reason === 'device-lost', 'Lost device result reached draw');
  assert(publication.draw(null, [admitted]) === 0, 'Lost device accepted a draw entry');
  entry.destroy();
  staging.destroy();
  job.destroy();
  assert(reason === 'destroyed', `Unexpected device loss reason ${reason}`);
  return { reason, mapOutcome, attempts: publication.attempts, drawCalls: publication.drawCalls, fallback: fallback(input, 'device-lost') };
}

async function smoke(options) {
  const context = await setup(options);
  if (!context) {
    const { input } = semanticFixtures().find(fixture => fixture.name === 'dense-16');
    return {
      status: 'unsupported', reason: 'no-WebGPU-adapter',
      webGl2Available: Boolean(document.createElement('canvas').getContext('webgl2')),
      fallback: fallback(input, 'no-WebGPU-adapter'),
    };
  }
  const { renderer } = context;
  try {
    const rows = [];
    for (const fixture of semanticFixtures()) {
      renderer.camera([fixture]);
      rows.push({ fixture: fixture.name, ...await checkInput(context, fixture, worstFaceCount(fixture.input.side)) });
    }
    for (const [side, batch] of [[32, 4], [64, 1]]) {
      const mixed = snapshot(createFixture({ terrain: 'mixed', side, batch }));
      renderer.camera(mixed);
      for (const packet of mixed) {
        rows.push({ fixture: `mixed-${side}-${packet.id}`, ...await checkInput(context, { ...packet, generation: 1 }, worstFaceCount(packet.input.side)) });
      }
    }
    const one = semanticFixtures().find(fixture => fixture.name === 'edit-before');
    renderer.camera([one]);
    for (const { capacity, fits } of capacityFixtures(6)) {
      const record = await checkInput(context, one, capacity);
      assert(record.overflow === !fits, 'Capacity control rejects wrong boundary');
      rows.push({ fixture: `capacity-${capacity}`, ...record });
    }
    const live = await lifecycle(context);
    const loss = await controlledLoss(context);
    return { status: 'completed', environment: context.environment, rows, live, loss };
  } finally {
    renderer.dispose();
    context.device.destroy();
  }
}

async function campaign(config) {
  const context = await setup(config);
  if (!context) return { status: 'unsupported', reason: 'no-WebGPU-adapter', rows: [] };
  try {
    const outcome = config.mode === 'fixed' ? await fixedProfile(context, config) : await measure(context, config);
    return { status: 'completed', environment: context.environment, ...outcome };
  } finally {
    context.renderer.dispose();
    context.device.destroy();
  }
}

let inputContext;
let inputReplay;
window.h32 = {
  smoke, campaign,
  async openInput(config) {
    inputContext = await setup(config);
    if (!inputContext) throw new Error('Input replay needs WebGPU');
    inputReplay = await makeInputReplay(inputContext);
    return inputContext.environment;
  },
  armInput(request) { return inputReplay.arm(request); },
  inputResult() { return inputReplay.result(); },
  closeInput() {
    inputContext.renderer.dispose();
    inputContext.device.destroy();
  },
};
