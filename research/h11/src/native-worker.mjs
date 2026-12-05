import { meshJob, wallTime } from './mesh.mjs';

self.onmessage = ({ data: job }) => {
  const result = meshJob(job);
  const packed = Float64Array.from(result.geometry);
  self.postMessage({ ...result, geometry: packed, ready: wallTime() }, [packed.buffer]);
};
self.postMessage('ready');
