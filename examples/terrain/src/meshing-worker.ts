import { meshChunk } from './mesh.js';
import { meshBufferBytes, packMeshBuffers } from './mesh-buffers.js';
import { packMesh } from './mesh-payload.js';
import { MAX_OUTPUT_BYTES, maxQuads, type Reply, type Request } from './meshing-protocol.js';

interface WorkerScope {
  onmessage: (event: MessageEvent<Request>) => void;
  postMessage(reply: Reply, transfer?: Transferable[]): void;
}

const scope = self as unknown as WorkerScope;
scope.onmessage = ({ data: request }) => {
  if (request.type === 'ping') {
    scope.postMessage({ type: 'ready', buffer: request.buffer }, [request.buffer]);
    return;
  }
  const { id, input, format } = request;
  try {
    if (![16, 32, 64].includes(input.side) || input.halo.byteLength !== (input.side + 2) ** 3) {
      throw new Error('Invalid terrain halo');
    }
    const { geometry, work } = meshChunk(input);
    const quads = geometry.materialIds.length;
    if (quads > maxQuads(input.side, format) || (format !== 'legacy' && meshBufferBytes(quads) > MAX_OUTPUT_BYTES)) {
      throw new Error('Terrain mesh exceeds the output byte limit');
    }
    const packingStarted = performance.now();
    const { buffer } = format === 'legacy' ? packMesh(geometry) : packMeshBuffers(geometry);
    scope.postMessage({ type: 'mesh', id, buffer, work, packMs: performance.now() - packingStarted }, [buffer]);
  } catch (error) {
    scope.postMessage({ type: 'error', id, message: String(error) });
  }
};
