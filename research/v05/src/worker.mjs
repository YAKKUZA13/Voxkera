import { createMeshingJob, openMaskKernel } from './kernel.mjs';

let mask, build;
self.onmessage = async ({ data: { action, payload } }) => {
  try {
    if (action === 'open') {
      if (payload !== 'ts') mask = await openMaskKernel(payload);
      build = createMeshingJob(mask);
      self.postMessage({ result: { ...mask?.cold } });
    } else if (action === 'growth') {
      self.postMessage({ result: mask.probeGrowth() });
    } else if (action === 'mesh') {
      const result = build(payload);
      self.postMessage({ result }, [result.buffer]);
      if (result.buffer.byteLength !== 0) throw new Error('Output packet did not transfer');
    } else throw new Error('Unknown V05 worker command');
  } catch (error) {
    self.postMessage({ error: String(error) });
  }
};
