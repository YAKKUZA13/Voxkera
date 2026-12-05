import { join, resolve } from 'node:path';
import { directory } from './protocol.mjs';

export const resultsRoot = process.env.VOXKERA_P3_RESULTS
  ? resolve(process.env.VOXKERA_P3_RESULTS) : join(directory, 'results');
