import { computeMeshes, pack, stamp, type Part } from './mesh-work';

self.onmessage = ({ data }: MessageEvent<{ job: number; parts: Part[]; transfer: boolean; probe?: string }>) => {
  try {
    const { job } = data;
    const result = computeMeshes(data.parts, data.probe);
    const packed = data.transfer ? pack(result.parts) : undefined;
    const postStart = stamp();
    let postEnd: number;
    if (packed) {
      const buffers = packed.map(part => part.values.buffer);
      self.postMessage({ job, packed, finished: result.finished }, { transfer: buffers });
      postEnd = stamp();
      if (buffers.some(buffer => buffer.byteLength !== 0 || !(buffer as ArrayBuffer & { detached: boolean }).detached)) {
        throw new Error('Transfer did not detach buffer');
      }
    } else {
      self.postMessage({ job, result });
      postEnd = stamp();
    }
    if (data.probe) self.postMessage({ job, stats: { postStart, postEnd, detached: Boolean(packed) } });
  } catch (error) {
    self.postMessage({ job: data.job, error: String(error) });
  }
};
self.postMessage({ ready: true });
