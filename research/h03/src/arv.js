import { run, start, stop } from '../runtime/browser.js';
import { workerResult } from './arv-job.js';

export async function makePool(workers) {
  await start({ workers });
  return {
    send(_index, args) {
      return run(workerResult, ...args);
    },
    close: stop,
  };
}
