import { jobsFor } from '../src/work.js';
import { reference } from '../src/reference.mjs';

let backend;

async function open(mode, lanes) {
  const started = performance.now();
  if (!crossOriginIsolated || typeof SharedArrayBuffer !== 'function') {
    throw new Error('Benchmark requires COOP/COEP and SharedArrayBuffer');
  }
  let cold;
  if (mode === 'wasm' || mode === 'rayon') {
    const { openWasm } = await import('./wasm.mjs');
    backend = await openWasm(mode, lanes);
    cold = backend.cold;
  } else {
    if (mode === 'arv') await import('../runtime/heap.js');
    const module = await import(mode === 'ts' ? './ts.js' : '../src/' + mode + '.js');
    const imported = performance.now();
    backend = await module.open(lanes, false);
    cold = { importMs: imported - started, instantiateMs: 0, poolMs: performance.now() - imported };
  }
  return { ...cold, openWallMs: performance.now() - started };
}

async function trials(config) {
  const { size, seed, lanes, rounds, warmup, samples } = config;
  const { target, expected } = reference(config);
  const jobs = jobsFor(size, lanes, rounds);
  const prepareStart = performance.now();
  const fixture = await backend.create(size, seed);
  const prepareWallMs = performance.now() - prepareStart;
  const prep = { ...fixture.prep, prepareWallMs };
  let verifiedValues = 0;
  const firstHash = bytes => crypto.subtle.digest('SHA-256', bytes).then(hash =>
    [...new Uint8Array(hash)].map(byte => byte.toString(16).padStart(2, '0')).join(''));

  async function once(hashFirst = false) {
    const start = performance.now();
    const results = await fixture.step(jobs);
    const computed = performance.now();
    const materialized = await fixture.snapshot();
    const end = performance.now();
    const snapshot = materialized.snapshot ?? materialized;
    if (results.length !== expected.length || results.some((result, lane) => result.sum !== expected[lane])) {
      throw new Error('Lane checksums differ from H10');
    }
    if (target.length !== snapshot.length || snapshot.some((value, index) => value !== target[index])) {
      throw new Error('Complete snapshot differs from H10');
    }
    verifiedValues += target.length;
    const sample = {
      dispatchComputeMs: computed - start,
      kernelMs: Math.max(...results.map(result => result.kernelMs)),
      readbackMs: end - computed,
      materializeMs: materialized.materializeMs ?? end - computed,
      totalMs: end - start,
      active: new Set(results.map(result => result.worker)).size,
    };
    if (hashFirst) sample.snapshotSha256 = await firstHash(snapshot);
    return sample;
  }

  const first = await once(true);
  for (let index = 0; index < warmup; index++) await once();
  const timings = [];
  for (let index = 0; index < samples; index++) timings.push(await once());
  return { prep, first, timings, verifiedValues };
}

globalThis.h18 = { open, trials, close: () => backend.close() };
