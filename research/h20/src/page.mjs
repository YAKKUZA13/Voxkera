import '../runtime/heap.js';
import { run, start, stop } from '../runtime/browser.js';
import { $internRef, $releaseString } from '../runtime/runtime.js';
import { drain, probe } from './heap-probe.mjs';
import { analyze, writeOneSlot } from './h20-job.mjs';

let mode;
let worker;

globalThis.h20 = {
  async open(profile) {
    mode = profile;
    if (mode === 'native-wire') {
      worker = new Worker(new URL('./h20-native.mjs', import.meta.url), { type: 'module' });
    } else await start({ workers: 1 });
    await this.pulse(0, 0);
  },
  async pulse(round, count) {
    const start = round * 4096;
    if (mode === 'minimal') {
      const result = await run(writeOneSlot, start, count);
      if (result.entries !== count || result.sum !== count * start + count * (count - 1) / 2) {
        throw new Error('Unexpected shared slot checksum');
      }
      return result;
    }
    const batch = Array.from({ length: count }, (_, i) => `h20:${(start + i).toString().padStart(10, '0')}${'u'.repeat(66)}`);
    const refs = mode === 'wire-interned' || mode === 'wire-inline' ? batch.map($internRef) : [];
    try {
      const result = worker ? await new Promise((resolve, reject) => {
        worker.onmessage = ({ data }) => resolve(data);
        worker.onerror = event => reject(new Error(event.message));
        worker.postMessage(batch);
      }) : await run(analyze, batch);
      if (result.entries !== count || result.sum !== count * start + count * (count - 1) / 2) {
        throw new Error('Unexpected wire checksum');
      }
      return result;
    } finally {
      for (const ref of refs) $releaseString(ref);
    }
  },
  snapshot() { return { stats: worker ? null : probe(), checkedRoots: 0 }; },
  cleanup() { if (!worker) drain(); },
  stop() { if (worker) worker.terminate(); else stop(); },
};
