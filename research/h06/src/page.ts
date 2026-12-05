import type { Sample } from './model.js';
import { manual } from './manual.js';
import { reset, verify } from './reference.js';

type Variant = 'compiled' | 'erased' | 'typed';
type Fixture = ReturnType<typeof import('./arv-kernel.js').create>;
let arena: Fixture;
let mode: Variant;

async function open(variant: Variant, maxCount: number) {
  if (!crossOriginIsolated || typeof SharedArrayBuffer !== 'function') throw new Error('Expected cross-origin isolation');
  mode = variant;
  const start = performance.now();
  await import('@arv/threads/heap');
  const { create } = await import('./arv-kernel.js');
  const imported = performance.now();
  arena = create(maxCount + 1); // The next row is a guard even for the largest sample.
  return {
    importMs: imported - start,
    fixtureMs: performance.now() - imported,
    layout: { rowStride: 24, rowOffsets: [8, 16], linkStride: 16, linkOffset: 8, numberStride: 8 },
  };
}

function measure(sample: Sample, repeats: number, timed: boolean) {
  const { count, passes } = sample;
  if (!Number.isInteger(count) || count < 0 || count >= arena.raw.capacity ||
      !Number.isInteger(passes) || passes < 0) throw new Error('Invalid H06 input');
  const timings = [];
  let digest;
  let output;
  for (let iteration = 0; iteration < repeats; iteration++) {
    reset(arena.raw, sample);
    const start = performance.now();
    const computed = mode === 'typed' ? manual(arena.raw, sample) : arena.compute(sample);
    const durationMs = performance.now() - start;
    const current = verify(arena.raw, sample, computed);
    if (digest !== undefined && (digest !== current || computed !== output)) {
      throw new Error('Identical samples diverged');
    }
    digest = current;
    output = computed;
    if (timed) timings.push(durationMs);
  }
  return { timings, output, digest, verifiedValues: repeats * (count + 1) * 4 };
}

Object.assign(globalThis, { h06: { open, measure } });
