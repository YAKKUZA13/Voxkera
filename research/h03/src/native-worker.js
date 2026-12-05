import { workerResult } from './kernel.js';

globalThis.onmessage = ({ data }) => {
  try {
    postMessage({ result: workerResult(...data) });
  } catch (error) {
    postMessage({ error: String(error) });
  }
};

postMessage({ ready: true });
