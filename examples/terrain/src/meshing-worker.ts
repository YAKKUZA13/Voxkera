import { greedyChunk, meshChunk } from './mesh.js';
import { meshBufferBytes, packMeshBuffers } from './mesh-buffers.js';
import { packMesh } from './mesh-payload.js';
import { MAX_OUTPUT_BYTES, maxQuads, type Reply, type Request } from './meshing-protocol.js';
import { createMeshWriters } from './mesh-writers.js';

interface WorkerScope {
  onmessage: (event: MessageEvent<Request>) => void;
  postMessage(reply: Reply, transfer?: Transferable[]): void;
}

const scope = self as unknown as WorkerScope;
const writeMesh = createMeshWriters();
scope.onmessage = ({ data: request }) => {
  if (request.type === 'ping') {
    scope.postMessage({ type: 'ready', buffer: request.buffer }, [request.buffer]);
    return;
  }
  if (request.crash) throw new Error('Injected terrain worker fault');
  const { id, input, format } = request;
  try {
    if (![8, 16, 32, 64].includes(input.side) || input.halo.byteLength !== (input.side + 2) ** 3) {
      throw new Error('Invalid terrain halo');
    }
    if (input.planes && (input.planes.length !== 3 || input.planes.some(planes =>
      planes.some((plane, index) => !Number.isInteger(plane) || plane < 0 || plane > input.side ||
        (index > 0 && plane <= planes[index - 1]))))) throw new Error('Invalid terrain mask planes');
    const limit = maxQuads(input.side, format);
    if (!input.planes && format !== 'legacy' && format !== 'packed') {
      const { raw, ...timing } = greedyChunk(input);
      const { buffer, clipMs, packMs, accounting } = writeMesh(raw, input, format, limit);
      scope.postMessage({ type: 'mesh', id, buffer, work: { ...timing, clipMs }, packMs, writer: accounting }, [buffer]);
      return;
    }
    const { geometry, work } = meshChunk(input);
    const quads = geometry.materialIds.length;
    if (quads > limit || (format !== 'legacy' && meshBufferBytes(quads) > MAX_OUTPUT_BYTES)) {
      throw new Error('Terrain mesh exceeds the output byte limit');
    }
    const packingStarted = performance.now();
    const { buffer } = format === 'legacy' ? packMesh(geometry) : packMeshBuffers(geometry);
    const writer = { allocatedBytes: buffer.byteLength, copiedBytes: buffer.byteLength - (format === 'legacy' ? 0 : meshBufferBytes(0)), scratchBytes: 0 };
    scope.postMessage({ type: 'mesh', id, buffer, work, packMs: performance.now() - packingStarted, writer }, [buffer]);
  } catch (error) {
    scope.postMessage({ type: 'error', id, message: String(error) });
  }
};
