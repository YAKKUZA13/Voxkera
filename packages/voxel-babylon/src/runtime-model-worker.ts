import { prepareRuntimeModel, type RuntimeWorkReply, type RuntimeWorkRequest } from './runtime-model-work.js';
import { RuntimeModelQuotaError } from './runtime-model-quota.js';

const worker = self as unknown as { onmessage: (event: MessageEvent<RuntimeWorkRequest>) => void;
  postMessage(reply: RuntimeWorkReply, buffers?: Transferable[]): void };

worker.onmessage = ({ data: { id, source, roles, maxPreparedBytes } }) => {
  try {
    const beganAt = performance.timeOrigin + performance.now();
    const prepared = prepareRuntimeModel(source, maxPreparedBytes, roles);
    const buffers = prepared.parts.flatMap(({ positions, normals, colors, indices }) =>
      [positions.buffer, normals.buffer, colors.buffer, indices.buffer]);
    worker.postMessage({ id, prepared, beganAt, sentAt: performance.timeOrigin + performance.now() }, buffers);
    if (buffers.some(buffer => buffer.byteLength !== 0)) throw new Error('Runtime buffer ownership did not transfer');
  } catch (error) {
    worker.postMessage({ id, error: error instanceof Error ? error.message : String(error), quota: error instanceof RuntimeModelQuotaError });
  }
};
