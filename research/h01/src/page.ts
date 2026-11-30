import '@arv/threads/heap';
import { run, start, stop } from '@arv/threads/browser';
import { type GreedyGeometry } from '@voxkera/voxel-core';
import { meshBatch, type Batch, type Sample } from './work';

type Backend = 'seq' | 'native' | 'arv';
type Reply = { ready: true } | { result: Batch } | { error: string };

const nativePool: Worker[] = [];
const reference = new Map<string, GreedyGeometry[]>();
let backend: Backend = 'seq';
let workers = 0;

function receive(worker: Worker, args?: Parameters<typeof meshBatch>): Promise<Reply> {
  return new Promise((resolve, reject) => {
    worker.onmessage = ({ data }: MessageEvent<Reply>) => resolve(data);
    worker.onerror = error => reject(new Error(error.message || 'Native worker failed'));
    worker.onmessageerror = () => reject(new Error('Native worker reply could not be decoded'));
    if (args) worker.postMessage(args);
  });
}

async function open(nextBackend: Backend, count: number) {
  const started = performance.now();
  backend = nextBackend;
  workers = count;
  if (backend === 'arv') await start({ workers: count });
  if (backend === 'native') {
    const readiness = Array.from({ length: count }, async () => {
      const worker = new Worker(new URL('./native-worker.ts', import.meta.url), { type: 'module', name: 'native' });
      nativePool.push(worker);
      if (!('ready' in await receive(worker))) throw new Error('Missing native worker readiness');
    });
    await Promise.all(readiness);
  }
  return performance.now() - started;
}

function close() {
  if (backend === 'arv') stop();
  for (const worker of nativePool.splice(0)) worker.terminate();
}

async function measure(sample: Sample) {
  const { fixture, side, seed, count } = sample;
  const started = performance.now();
  let batches: Batch[];
  if (backend === 'seq') {
    batches = [meshBatch(fixture, side, seed, 0, count)];
  } else {
    const active = Math.min(count, workers);
    batches = await Promise.all(Array.from({ length: active }, async (_, i) => {
      const offset = Math.floor(i * count / active);
      const end = Math.floor((i + 1) * count / active);
      if (backend === 'arv') return run(meshBatch, fixture, side, seed, offset, end);
      const reply = await receive(nativePool[i]!, [fixture, side, seed, offset, end]);
      if ('result' in reply) return reply.result;
      throw new Error('error' in reply ? reply.error : 'Missing native worker result');
    }));
  }
  const e2eMs = performance.now() - started;

  // Validate the whole batch after the end-to-end clock has stopped.
  const key = JSON.stringify(sample);
  let expected = reference.get(key);
  if (!expected) {
    expected = meshBatch(fixture, side, seed, 0, count).results;
    reference.set(key, expected);
  }
  let compared = 0;
  let quads = 0;
  let numericBytes = 0;
  for (const batch of batches) {
    if (batch.offset !== compared) throw new Error('Missing, repeated, or reordered chunk');
    for (const actual of batch.results) {
      const target = expected[compared++];
      if (!target) throw new Error('Unexpected extra chunk');
      for (const field of ['positions', 'indices', 'colors', 'normals', 'materialIds'] as const) {
        const a = actual[field];
        const b = target[field];
        if (a?.length !== b?.length) {
          throw new Error(`Mesh mismatch in ${field} of chunk ${compared - 1}`);
        }
        if (!a || !b) continue;
        for (let i = 0; i < a.length; i++) {
          if (a[i] !== b[i] || !Number.isFinite(a[i])) {
            throw new Error(`Mesh mismatch in ${field}[${i}] of chunk ${compared - 1}`);
          }
        }
        numericBytes += a.length * 8;
      }
      quads += actual.indices.length / 6;
    }
  }
  if (compared !== count) throw new Error(`Expected ${count} chunks, received ${compared}`);

  return {
    e2eMs,
    kernelSpanMs: Math.max(...batches.map(batch => batch.ended)) - Math.min(...batches.map(batch => batch.started)),
    ranges: batches.map(({ offset, started, ended, generatedMs, results }) => ({
      offset, count: results.length, started, ended, generatedMs,
    })),
    quads,
    numericBytes,
    correctness: 'pass',
  };
}

Object.assign(globalThis, { h01: { open, close, measure } });
