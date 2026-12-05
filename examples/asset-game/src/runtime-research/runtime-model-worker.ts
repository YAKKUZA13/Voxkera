import { prepareRuntimeModel, type RuntimeWorkReply, type RuntimeWorkRequest } from './runtime-model-work.js';

const worker = self as unknown as { onmessage: (event: MessageEvent<RuntimeWorkRequest>) => void;
  postMessage(reply: RuntimeWorkReply, buffers?: Transferable[]): void };

worker.onmessage = ({ data: { id, source, roles } }) => {
  try {
    const beganAt = performance.timeOrigin + performance.now();
    const iterator = prepareRuntimeModel(source, roles);
    let result = iterator.next();
    while (!result.done) result = iterator.next();
    const prepared = result.value;
    const buffers = prepared.parts.flatMap(({ positions, normals, colors, indices }) =>
      [positions.buffer, normals.buffer, colors.buffer, indices.buffer]);
    worker.postMessage({ id, prepared, beganAt, sentAt: performance.timeOrigin + performance.now() }, buffers);
    if (buffers.some(buffer => buffer.byteLength !== 0)) throw new Error('Runtime buffer ownership did not transfer');
  } catch (error) {
    worker.postMessage({ id, error: String(error) });
  }
};
