import { meshBatch } from './work';

self.onmessage = ({ data }: MessageEvent<Parameters<typeof meshBatch>>) => {
  try {
    self.postMessage({ result: meshBatch(...data) });
  } catch (error) {
    self.postMessage({ error: String(error) });
  }
};
self.postMessage({ ready: true });
