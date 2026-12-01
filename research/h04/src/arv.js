import { SharedArray, i32 } from '../runtime/threads.js';
import { run, start, stop } from '../runtime/browser.js';
import { cellViews, consumeShared } from './arv-job.js';

export async function makeDriver(_mode, maxWords) {
  const cell = new SharedArray(i32, maxWords + 2);
  const slot = cellViews(cell);
  await start({ workers: 1 });
  return {
    slot,
    async send({ sequence, words, read, proof }) {
      const reply = await run(consumeShared, cell, sequence, words, read, proof);
      return { reply, arrival: performance.now(), postMs: null, detachedOut: null, detachedBack: null };
    },
    close: stop,
  };
}
