import { prepareRuntimeModel, type RuntimeWorkReply, type RuntimeWorkRequest } from './runtime-model-work.js';
import { RuntimeModelQuotaError } from './runtime-model-quota.js';
import { openRustGreedyMesher } from './runtime-rust-kernel.js';

const worker = self as unknown as { onmessage: (event: MessageEvent<RuntimeWorkRequest>) => void;
  postMessage(reply: RuntimeWorkReply, buffers?: Transferable[]): void };

const kernels = new Map<string, ReturnType<typeof openRustGreedyMesher>>();
worker.onmessage = async ({ data: { id, source, roles, maxPreparedBytes, profile, wasmKernel } }) => {
  try {
    const beganAt = performance.timeOrigin + performance.now();
    const key = wasmKernel && `${wasmKernel.backend}:${wasmKernel.url}`;
    if (key && wasmKernel && !kernels.has(key)) {
      const initialization = openRustGreedyMesher(wasmKernel);
      kernels.set(key, initialization);
      initialization.catch(() => kernels.delete(key));
    }
    const kernel = key ? await kernels.get(key) : undefined;
    const before = kernel?.stats();
    const prepared = prepareRuntimeModel(source, maxPreparedBytes, roles, kernel?.mesher, profile);
    const after = kernel?.stats();
    if (before && after) prepared.kernel = { dispatches: after.dispatches - before.dispatches,
      copiedInputBytes: after.copiedInputBytes - before.copiedInputBytes, residentBytes: after.residentBytes };
    const buffers = prepared.parts.map(part => part.positions.buffer);
    worker.postMessage({ id, prepared, beganAt, sentAt: performance.timeOrigin + performance.now() }, buffers);
    if (buffers.some(buffer => buffer.byteLength !== 0)) throw new Error('Runtime buffer ownership did not transfer');
  } catch (error) {
    worker.postMessage({ id, error: error instanceof Error ? error.message : String(error), quota: error instanceof RuntimeModelQuotaError });
  }
};
