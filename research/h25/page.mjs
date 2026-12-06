import { makeNative } from './native.mjs';
import { makeBabylon, geometryWitness } from './babylon.mjs';
import { applyFrame, buildWorld } from './fixture.mjs';
import { makeGeometryProvider } from './geometry.mjs';
import { createCpuCull, makeChunks, oracleRows, visibilityProof } from './visibility.mjs';

const now = () => performance.now();
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const animationFrame = () => new Promise(resolve => requestAnimationFrame(resolve));
const modes = ['cpu', 'readback', 'resident'];

function canvasFor(workload) {
  const canvas = document.createElement('canvas');
  canvas.width = workload.width;
  canvas.height = workload.height;
  canvas.tabIndex = 0;
  canvas.setAttribute('aria-label', 'Visibility rendering surface');
  document.querySelector('#stage').replaceChildren(canvas);
  canvas.focus();
  return canvas;
}

function model(workload, owlText) {
  return makeGeometryProvider(workload.geometry === 'owl' ? owlText : null);
}

function backend(world, workload, variant, owlText) {
  const canvas = canvasFor(workload);
  const geometry = model(workload, owlText);
  return variant === 'babylon' ? makeBabylon(canvas, world, geometry) : makeNative(canvas, world, variant, { ...workload, geometry });
}

function describes(renderer) {
  const { identity, limits, features, memory, setup, timestampsSupported, support } = renderer;
  return { identity, limits, features, memory, setup, timestampsSupported, support };
}

window.runH25 = async ({ workload, variant, owlText }) => {
  window.h25Phase = 'setup';
  window.h25GoAt = null;
  let renderer;
  const inputs = [], samples = [], allFences = [], waiting = [];
  let queue = [], marker = false, previousRaf = null, previousSubmit = null;
  let setup, cold, start, end;
  const prepareAt = now();
  const world = buildWorld(workload);
  const fixtureMs = now() - prepareAt;

  function onInput(event) {
    if (!event.isTrusted || event.repeat || !['KeyA', 'KeyD'].includes(event.code)) return;
    marker = event.code === 'KeyD';
    waiting.push({ eventAt: event.timeStamp, handlerAt: now(), marker, code: event.code, frameAt: null });
  }

  async function draw(step, record) {
    const throttleAt = now();
    if (queue.length >= 2) await queue.shift();
    const throttledMs = now() - throttleAt;
    const rafAt = await animationFrame();
    const before = now();
    const camera = applyFrame(world, workload, step);
    const updateMs = now() - before;
    const drawnMarker = marker;
    const ingressed = waiting.splice(0);
    const { timed, fence, discarded } = await renderer.frame(camera, { marker: drawnMarker });
    if (discarded || !timed) throw new Error('Current frame was unexpectedly discarded');
    for (const event of ingressed) {
      if (event === ingressed.at(-1) && event.marker === drawnMarker) event.frameAt = timed.submitAt;
      if (record) inputs.push(event);
    }
    const sample = { ...timed, step, updateMs, activeCpuWorkMs: timed.cpuWorkMs + updateMs,
      rafAt, rafIntervalMs: previousRaf === null ? null : rafAt - previousRaf,
      previousSubmit, submitIntervalMs: previousSubmit === null ? null : timed.submitAt - previousSubmit,
      throttleWaitMs: throttledMs };
    previousRaf = rafAt;
    previousSubmit = timed.submitAt;
    if (fence) {
      const completed = fence.then(proof => {
        sample.queueCompletionMs = proof.doneAt - timed.submitAt;
        if (proof.error) sample.queueError = proof.error;
      });
      allFences.push(completed);
      queue.push(completed);
    }
    if (record) samples.push(sample);
    return sample;
  }

  try {
    renderer = await backend(world, workload, variant, owlText);
    if (renderer.outcome !== 'ready') return { outcome: renderer.outcome, reason: renderer.reason, support: renderer.support };
    setup = describes(renderer);
    const coldAt = now();
    cold = await draw(0, false);
    let waited = 0;
    while (variant === 'babylon' && cold.drawCalls === 0 && waited < 45) {
      cold = await draw(0, false);
      waited++;
    }
    if (!cold.drawCalls && variant === 'babylon') throw new Error('Stock renderer did not issue a cold draw');
    const firstDrawMs = cold.submitAt - coldAt;
    for (let frame = 0; frame < workload.warmup; frame++) await draw(frame, false);
    await Promise.all(queue);
    queue = [];
    // Preserve the complete submit interval crossing the start boundary.
    window.addEventListener('keydown', onInput);
    window.h25Phase = 'armed';
    while (!Number.isFinite(window.h25GoAt)) await sleep(5);
    await sleep(Math.max(0, window.h25GoAt - Date.now()));
    previousRaf = previousSubmit = null;
    start = now();
    window.h25Phase = 'running';
    for (let frame = 0; frame < workload.frames; frame++) await draw(frame, true);
    end = now();
    await Promise.all(allFences);
    if (waiting.length) inputs.push(...waiting.splice(0));
    const errors = [...(renderer.errors ?? []), ...samples.flatMap(sample => sample.queueError ? [sample.queueError] : [])];
    return { outcome: errors.length ? 'failed' : 'completed', renderer: setup, errors, fixtureMs,
      crossOriginIsolated, dpr: devicePixelRatio, timeOrigin: performance.timeOrigin, cold, firstDrawMs, start, end, samples, inputs,
      world: { count: world.ids.length, groups: world.groups.length, liveAtEnd: world.live.reduce((sum, live) => sum + live, 0),
        span: world.span, grouping: world.provenance } };
  } finally {
    window.removeEventListener('keydown', onInput);
    await Promise.allSettled(allFences);
    renderer?.close?.();
    window.h25Phase = 'done';
  }
};

async function hashIds(ids) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', Uint32Array.from(ids)));
  return Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
}

function keptBabylon(world, witness, rendered) {
  const rows = new Set(rendered);
  return { witness: witness.length, actual: rendered.length, unique: rows.size,
    missing: witness.filter(row => !rows.has(row)).slice(0, 20).map(row => world.ids[row]) };
}

export async function proveScene(workload, owlText, selected, ticks) {
  const controls = [];
  const descriptors = {};
  const reference = new Map();
  for (const variant of selected) {
    const world = buildWorld(workload);
    let renderer;
    const samples = [];
    try {
      renderer = await backend(world, { ...workload, audit: true }, variant, owlText);
      if (renderer.outcome !== 'ready') {
        controls.push({ variant, outcome: renderer.outcome, reason: renderer.reason, support: renderer.support });
        continue;
      }
      descriptors[variant] = describes(renderer);
      for (const tick of ticks) {
        const camera = applyFrame(world, workload, tick);
        const expected = oracleRows(world, camera);
        if (variant === 'babylon') {
          // A separate warm loop lets stock async material compilation finish.
          let submitted;
          for (let warm = 0; warm < 45; warm++) {
            await animationFrame();
            submitted = await renderer.frame(camera);
            if (submitted.timed.drawCalls) break;
          }
          const { timed } = await renderer.frame(camera, { audit: true });
          const witness = geometryWitness(world, camera, model(workload, owlText));
          const proof = keptBabylon(world, witness, timed.visibleRows);
          samples.push({ tick, passed: proof.missing.length === 0 && proof.actual === proof.unique,
            ...proof, draws: timed.drawCalls, oracleSphere: expected.length, raster: timed.pixelHash });
        } else {
          const { timed, fence } = await renderer.frame(camera, { audit: true });
          await fence;
          const view = timed.auditVisibility;
          const { ids, ...proof } = visibilityProof(world, view, expected);
          const hash = await hashIds(ids);
          const hashes = { ids: hash, raster: timed.pixelHash };
          const matches = !reference.has(tick) || reference.get(tick).ids === hash && reference.get(tick).raster === timed.pixelHash;
          if (!reference.has(tick)) reference.set(tick, hashes);
          const nonzeroArgs = view.counts.reduce((sum, count) => sum + Number(count !== 0), 0);
          samples.push({ tick, ...proof, passed: proof.passed && matches && !view.overflow,
            expectedFraction: expected.length / world.ids.length, fractionOfLive: expected.length /
              world.live.reduce((sum, value) => sum + value, 0),
            actual: proof.actual, ...hashes, matches, nonzeroArgs, issuedCommands: timed.drawCalls,
            indirectCommands: timed.indirectDrawCalls, overflow: view.overflow ?? 0 });
        }
      }
      controls.push({ variant, outcome: samples.every(sample => sample.passed) && !(renderer.errors?.length) ? 'completed' : 'failed',
        samples, errors: renderer.errors ?? [] });
    } catch (error) {
      controls.push({ variant, outcome: 'failed', reason: String(error), samples, errors: renderer?.errors ?? [] });
    } finally { renderer?.close?.(); }
  }
  return { id: workload.id, controls, descriptors };
}

window.auditH25 = ({ workload, owlText, variants, ticks }) => proveScene(workload, owlText, variants, ticks);

window.profileH25 = async ({ workload, owlText, variants, ticks }) => {
  const reports = [];
  for (const variant of variants.filter(variant => modes.includes(variant))) {
    const world = buildWorld(workload);
    let renderer;
    try {
      renderer = await backend(world, { ...workload, profile: true }, variant, owlText);
      if (renderer.outcome !== 'ready') {
        reports.push({ variant, outcome: renderer.outcome, reason: renderer.reason });
        continue;
      }
      const frames = [];
      for (const tick of ticks) {
        await animationFrame();
        const { timed, fence } = await renderer.frame(applyFrame(world, workload, tick));
        await fence;
        frames.push({ tick, ...timed });
      }
      reports.push({ variant, outcome: renderer.errors.length ? 'failed' : 'completed', renderer: describes(renderer),
        timed: frames, notes: renderer.timestampsSupported ? null : 'timestamp-query unavailable', errors: renderer.errors });
    } catch (error) { reports.push({ variant, outcome: 'failed', reason: String(error) }); }
    finally { renderer?.close?.(); }
  }
  return { id: workload.id, reports };
};

function edgeWorld(workload) {
  const world = buildWorld(workload);
  const radius = .5;
  const z = 9;
  const side = z * workload.tanY * workload.aspect;
  const boundary = radius * Math.hypot(1, workload.tanY * workload.aspect);
  const centers = [
    [0, 0, .25, 0], [0, 0, .24995, 0], [0, 0, -.5, .2], [0, 0, 256, 0], [0, 0, 257, 0],
    [side + boundary - .0003, 0, z, radius], [-side - boundary + .0003, 0, z, radius],
    [side + boundary + .04, 0, z, radius], [0, 0, -20, 32], [0, 0, 4, 1],
    [0, z * workload.tanY + .07, z, .1], [-30, -30, -30, 0],
  ];
  for (const [row, point] of centers.entries()) {
    world.bounds.set(point, row * 4);
    world.matrices.set(point.slice(0, 3), row * 16 + 12);
    world.live[row] = Number(row !== 9);
  }
  world.chunks = makeChunks(world);
  return world;
}

window.lifecycleH25 = async workload => {
  const outline = { ...workload, audit: true };
  const acquired = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' });
  if (!acquired) {
    const fallback = await proveScene(workload, null, ['babylon'], [0, 7, 8]);
    return { outcome: fallback.controls[0].outcome, webgpu: 'unsupported', fallback };
  }
  const scenarios = { edge: [], overflow: null, stale: null, loss: null, fallback: null };
  let renderer;
  try {
    const edgeWork = { ...outline, count: 12, geometryCount: 1, materialCount: 1, layout: 'uniform', motion: 'fixed' };
    const world = edgeWorld(edgeWork);
    const camera = applyFrame(world, edgeWork, 0);
    const expected = oracleRows(world, camera);
    for (const variant of modes) {
      renderer = await backend(world, edgeWork, variant, null);
      const { timed, fence } = await renderer.frame(camera, { audit: true });
      await fence;
      const { ids, ...proof } = visibilityProof(world, timed.auditVisibility, expected);
      scenarios.edge.push({ variant, ...proof, ids, errors: renderer.errors });
      renderer.close();
      renderer = undefined;
    }

    const busy = buildWorld({ ...workload, visibility: .95 });
    const still = applyFrame(busy, workload, 0);
    const expectedBusy = oracleRows(busy, still);
    renderer = await backend(busy, { ...outline, capacityTest: true }, 'resident', null);
    const limited = await renderer.frame(still, { audit: true });
    const { counts, capacities, overflow } = limited.timed.auditVisibility;
    const sameSet = expectedBusy.length;
    const issued = limited.timed.indirectDrawCalls;
    const result = visibilityProof(busy, limited.timed.auditVisibility, expectedBusy, capacities);
    scenarios.overflow = { passed: overflow > 0 && counts[0] === capacities[0] && issued > 0 &&
      result.problems.length === 0 && renderer.errors.length === 0, counts: Array.from(counts), capacities, overflow,
      originallyExpected: sameSet, clamped: result.actual, invalid: result.problems };
    await limited.fence;
    renderer.close();

    renderer = await backend(busy, outline, 'readback', null);
    const old = await renderer.frame(still, { beforeRead: () => renderer.invalidate() });
    const fresh = await renderer.frame(still, { audit: true });
    const freshProof = visibilityProof(busy, fresh.timed.auditVisibility, expectedBusy);
    scenarios.stale = { passed: old.discarded === true && freshProof.passed && !(renderer.errors?.length),
      oldDiscarded: old.discarded === true, readBytes: old.stageReadBytes, current: freshProof.actual };
    await fresh.fence;
    let rejection;
    try { await renderer.frame(still, { beforeRead: () => renderer.device.destroy() }); }
    catch (error) { rejection = { name: error.name, text: String(error) }; }
    const lost = await renderer.lost;
    scenarios.loss = { passed: lost.reason === 'destroyed' && Boolean(rejection), lost, rejection };
    renderer.close();
    renderer = undefined;
    scenarios.fallback = await proveScene(workload, null, ['babylon'], [0, 7, 8]);
    const passed = scenarios.edge.length === 3 && scenarios.edge.every(item => item.passed && !item.errors.length) &&
      scenarios.overflow.passed && scenarios.stale.passed && scenarios.loss.passed &&
      scenarios.fallback.controls[0].outcome === 'completed';
    return { outcome: passed ? 'completed' : 'failed', ...scenarios };
  } catch (error) {
    return { outcome: 'failed', reason: String(error), ...scenarios };
  } finally { renderer?.close(); }
};

window.proofH25Visibility = ({ workload, ticks }) => {
  const world = buildWorld(workload);
  return ticks.map(tick => {
    const camera = applyFrame(world, workload, tick);
    const expected = oracleRows(world, camera);
    const candidate = createCpuCull(world, world.chunks)(camera.planes);
    const { ids, ...proof } = visibilityProof(world, candidate, expected);
    return { tick, ...proof, fraction: expected.length / world.ids.length, maximumGroup: Math.max(...candidate.counts) };
  });
};
