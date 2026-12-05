import { register } from '../runtime/threads.js';
import { workerResult } from './kernel.js';

register('src/arv-job.js', { workerResult });

export { workerResult };
