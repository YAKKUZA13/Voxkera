import { DIMENSIONS, makeFixture } from './fixture.mjs';
import { basisReference, inspect } from './reference.mjs';
import { makeSequential, makeWorkers } from './cpu.mjs';
import { makeGpu } from './gpu.mjs';

let engine;
let curve;
let references;
let precision;
async function open(mode, lanes) {
  if (!crossOriginIsolated) throw new Error('Cross-origin isolation required');
  precision = mode === 'ts64' ? 'f64' : 'f32';
  const begin = performance.now();
  switch (mode) {
    case 'ts32':
    case 'ts64': engine = makeSequential(mode === 'ts32'); break;
    case 'sab': engine = makeWorkers(lanes); break;
    case 'arv':
      await import('../runtime/heap.js');
      engine = await (await import('./arv.js')).makeArv(lanes);
      break;
    case 'webgpu': engine = await makeGpu(); break;
    default: throw new Error(`Unknown backend: ${mode}`);
  }
  return { openMs: performance.now() - begin, info: engine.info, unsupported: engine.unsupported };
}

function prepareProfile(profile, maxSize) {
  curve = makeFixture(profile, maxSize);
  references = curve.parameters.map(params => basisReference(curve, params));
  return { degree: curve.degree, controls: Array.from(curve.controls), knots: Array.from(curve.knots),
    edges: curve.edges, controlCount: curve.controlCount };
}

async function measure(size, warmup, sampleCount) {
  const started = performance.now();
  const backend = await engine.prepare(curve, size);
  const setupMs = performance.now() - started;
  const inputs = curve.parameters.map(params => params.subarray(0, size));
  let maxAbs = 0;
  let maxRatio = 0;
  let compared = 0;
  async function step(index) {
    const { output, ...sample } = await backend.step(inputs[index]);
    const observed = inspect(output, references[index], size * DIMENSIONS, precision);
    maxAbs = Math.max(maxAbs, observed.maxAbs);
    maxRatio = Math.max(maxRatio, observed.maxRatio);
    compared += observed.compared;
    return sample;
  }
  try {
    const first = await step(0);
    for (let i = 0; i < warmup; i++) await step((i + 1) % inputs.length);
    const samples = [];
    for (let i = 0; i < sampleCount; i++) samples.push(await step(i % inputs.length));
    return { setupMs, first, samples, correctness: { maxAbs, maxRatio, compared } };
  } finally {
    backend.close?.();
  }
}

async function close() {
  await engine?.close?.();
}
Object.assign(globalThis, { h13: { open, prepareProfile, measure, close } });
