import { createIndex, readItems, writeItems } from './local.mjs';

const index = createIndex();
self.onmessage = ({ data: { id, kind, input } }) => {
  try {
    let result;
    if (kind === 'change') result = writeItems(index, input);
    if (kind === 'query') result = readItems(index, input);
    self.postMessage({ id, result });
  } catch (error) {
    self.postMessage({ id, error: String(error) });
  }
};
