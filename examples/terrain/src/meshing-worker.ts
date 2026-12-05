import { greedyChunk, meshChunk } from './mesh.js';
import { meshBufferBytes, packMeshBuffers } from './mesh-buffers.js';
import { packMesh } from './mesh-payload.js';
import { MAX_OUTPUT_BYTES, maxQuads, type Reply, type Request } from './meshing-protocol.js';
import { createMeshWriters } from './mesh-writers.js';
import { MAX_REUSABLE_SHARED_BYTES, readSharedPacket, transportNow, writeSharedPacket, type MeshTransport } from './meshing-transport.js';

interface WorkerScope {
  onmessage: (event: MessageEvent<Request>) => void;
  postMessage(reply: Reply, transfer?: Transferable[]): void;
}

const scope = self as unknown as WorkerScope;
const writeMesh = createMeshWriters();
const totals = { messages: 0, inputBytes: 0, outputBytes: 0 };
let sharedOutput: SharedArrayBuffer | undefined;
type PrivateReply = Omit<Extract<Reply, { type: 'mesh' }>, 'buffer' | 'transport'> & { buffer: ArrayBuffer };

function sendMesh(mesh: PrivateReply, mode: MeshTransport | undefined, startedAt: number, inputReadyAt: number,
  inputBytes: number) {
  if (!mode) {
    scope.postMessage(mesh, [mesh.buffer]);
    return;
  }
  const outputReadyAt = transportNow();
  const bytes = mesh.buffer.byteLength;
  const buffer = mode === 'sab' ? writeSharedPacket(new Uint8Array(mesh.buffer), mesh.id, sharedOutput) : mesh.buffer;
  if (!(buffer instanceof ArrayBuffer) && buffer.memory.byteLength <= MAX_REUSABLE_SHARED_BYTES) sharedOutput = buffer.memory;
  totals.messages++;
  totals.inputBytes += inputBytes;
  totals.outputBytes += bytes;
  const reply = { ...mesh, buffer, transport: { startedAt, inputReadyAt, outputReadyAt, ...totals } };
  scope.postMessage(reply, mode === 'transfer' ? [mesh.buffer] : []);
  if (mesh.buffer.byteLength !== (mode === 'transfer' ? 0 : bytes)) throw new Error('Invalid terrain output ownership');
}

scope.onmessage = ({ data: request }) => {
  if (request.type === 'ping') {
    scope.postMessage({ type: 'ready', buffer: request.buffer }, [request.buffer]);
    return;
  }
  if (request.crash) throw new Error('Injected terrain worker fault');
  const { id, input: wire, format, transport } = request;
  try {
    const startedAt = transport ? transportNow() : 0;
    if (![8, 16, 32, 64].includes(wire.side)) throw new Error('Invalid terrain halo size');
    const haloBytes = (wire.side + 2) ** 3;
    if ((transport === 'sab') !== Boolean(request.sharedHalo) || (request.sharedHalo && wire.halo.byteLength)) {
      throw new Error('Invalid shared halo transport');
    }
    const input = request.sharedHalo ? { ...wire, halo: new Uint8Array(readSharedPacket(request.sharedHalo, id, haloBytes)) } : wire;
    const inputReadyAt = transport ? transportNow() : 0;
    if (input.halo.byteLength !== haloBytes) {
      throw new Error('Invalid terrain halo');
    }
    if (input.lod !== undefined && ((input.lod !== 2 && input.lod !== 4) || input.planes)) {
      throw new Error('Invalid terrain LOD request');
    }
    if (input.planes && (input.planes.length !== 3 || input.planes.some(planes =>
      planes.some((plane, index) => !Number.isInteger(plane) || plane < 0 || plane > input.side ||
        (index > 0 && plane <= planes[index - 1]))))) throw new Error('Invalid terrain mask planes');
    const limit = maxQuads(input.side, format);
    if (!input.planes && format !== 'legacy' && format !== 'packed') {
      const { raw, ...timing } = greedyChunk(input);
      const { buffer, clipMs, packMs, accounting } = writeMesh(raw, input, format, limit);
      sendMesh({ type: 'mesh', id, buffer, work: { ...timing, clipMs }, packMs, writer: accounting },
        transport, startedAt, inputReadyAt, haloBytes);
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
    sendMesh({ type: 'mesh', id, buffer, work, packMs: performance.now() - packingStarted, writer },
      transport, startedAt, inputReadyAt, haloBytes);
  } catch (error) {
    scope.postMessage({ type: 'error', id, message: String(error) });
  }
};
