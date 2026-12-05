import { openLocal } from './wasm.mjs';

let fixture;
self.onmessage = async ({ data: { action, payload } }) => {
  try {
    if (action === 'open') {
      fixture = await openLocal('rayon', payload);
      self.postMessage({ result: fixture.cold });
    } else {
      const result = await fixture[action](payload);
      self.postMessage({ result }, action === 'snapshot' ? [result.snapshot.buffer] : []);
    }
  } catch (error) {
    self.postMessage({ error: error.stack || String(error) });
  }
};
