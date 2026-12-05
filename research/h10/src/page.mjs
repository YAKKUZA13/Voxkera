import { jobsFor } from './work.js';
import { reference } from './reference.mjs';

let backend;
async function open(mode, lanes) {
  if (!crossOriginIsolated) throw new Error('H10 requires cross-origin isolation');
  const began = performance.now();
  if (mode === 'arv') await import('../runtime/heap.js');
  const module = await (mode === 'arv' ? import('./arv.js') : import('./sab.js'));
  const ready = performance.now();
  backend = await module.open(lanes, mode === 'padded');
  return { importMs: ready - began, poolMs: performance.now() - ready };
}

async function measure(config) {
  const { size, seed, lanes, rounds, warmup, samples } = config;
  const { expected, target } = reference(config);
  const begin = performance.now();
  const fixture = await backend.create(size, seed);
  const setupMs = performance.now() - begin;
  const jobs = jobsFor(size, lanes, rounds);
  let minActive = lanes;
  let maxActive = 0;

  async function once() {
    const start = performance.now();
    const results = await fixture.step(jobs);
    const endToEndMs = performance.now() - start;
    if (results.length !== expected.length || results.some((result, index) => result.sum !== expected[index])) {
      throw new Error('Worker output failed the lane checksum');
    }
    const active = new Set(results.map(lane => lane.worker)).size;
    minActive = Math.min(minActive, active);
    maxActive = Math.max(maxActive, active);
    return [endToEndMs, Math.max(...results.map(lane => lane.kernelMs)), active];
  }

  const first = await once();
  for (let index = 0; index < warmup; index++) await once();
  const timings = [];
  for (let index = 0; index < samples; index++) timings.push(await once());
  const actual = fixture.snapshot();
  if (target.length !== actual.length || actual.some((value, index) => value !== target[index])) {
    throw new Error('Complete snapshot differs from the reference');
  }
  return { setupMs, first, timings, minActive, maxActive, verifiedValues: actual.length };
}

async function mutation(file, mode) {
  if (mode === 'arv') await import('../runtime/heap.js');
  const module = await import(new URL('../' + file, import.meta.url));
  try {
    return { value: module.probe() };
  } catch (error) {
    return { error: { name: error.name, message: error.message } };
  }
}
Object.assign(globalThis, { h10: { open, measure, mutation, close: () => backend.close() } });
