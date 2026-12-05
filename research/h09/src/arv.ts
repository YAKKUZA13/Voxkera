import { atomic, i32, SharedArray, struct, type Struct } from '@arv/threads';
import { run, start, stop } from '@arv/threads/browser';
import { CELLS, HASH_START, hashCell, STRIDE, valueAt } from './kernel.js';

const Stamps = struct({ left: i32, right: i32 });

export function laneJob(output: SharedArray<number>, stamps: Struct<typeof Stamps>,
                        lane: number, version: number, iterations: number) {
  let hash = HASH_START;
  for (let index = lane * STRIDE; index < (lane + 1) * STRIDE; index++) {
    const value = valueAt(index, version, iterations);
    output[index] = value;
    hash = hashCell(hash, value);
  }
  if (lane === 0) atomic.store(stamps, 'left', version | 0);
  else atomic.store(stamps, 'right', version | 0);
  return hash;
}

export async function makeArv() {
  await start({ workers: 2 });
  const first = new SharedArray(Number, CELLS);
  const second = new SharedArray(Number, CELLS);
  const firstStamps = new Stamps();
  const secondStamps = new Stamps();
  return {
    step: async (slot: number, version: number, iterations: number, target: Float64Array) => {
      const buffer = slot === 0 ? first : second;
      const stamps = slot === 0 ? firstStamps : secondStamps;
      const result = await Promise.all([
        run(laneJob, buffer, stamps, 0, version, iterations),
        run(laneJob, buffer, stamps, 1, version, iterations),
      ]);
      if (atomic.load(stamps, 'left') !== version || atomic.load(stamps, 'right') !== version) {
        throw new Error('ARV shards did not publish the same version');
      }
      for (let index = 0; index < CELLS; index++) target[index] = buffer[index];
      return result;
    },
    close: stop,
  };
}
