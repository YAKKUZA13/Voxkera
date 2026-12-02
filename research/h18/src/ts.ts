import { seedRow, transform, type Fixture } from '../src/work.js';

export async function open(lanes: number) {
  if (lanes !== 1) throw new Error('TypeScript runs on the page');
  return {
    async create(size: number, seed: number): Promise<Fixture> {
      const data = new Float64Array(size * 6);
      for (let index = 0; index < size; index++) data.set(seedRow(index, seed), index * 6);
      return {
        async step(jobs) {
          const started = performance.now();
          let sum = 0;
          const { lo, hi, rounds } = jobs[0];
          for (let index = lo; index < hi; index++) {
            const offset = index * 6;
            const tx = transform(data[offset], data[offset + 2], rounds);
            const ty = transform(data[offset + 1], data[offset + 3], rounds);
            data[offset + 4] = tx;
            data[offset + 5] = ty;
            sum += tx + ty;
          }
          return [{ sum, kernelMs: performance.now() - started, worker: 'page' }];
        },
        snapshot: () => data.slice(),
      };
    },
    close() {},
  };
}
