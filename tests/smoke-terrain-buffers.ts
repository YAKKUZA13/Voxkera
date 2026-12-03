import assert from 'node:assert/strict';
import { allocateMeshBuffers, packMeshBuffers, readMeshBuffers, sealMeshBuffers } from '../examples/terrain/src/mesh-buffers.js';

for (const [quads, width] of [[16_383, 2], [16_384, 2], [16_385, 4]] as const) {
  const mesh = allocateMeshBuffers(quads);
  mesh.positions.set([-.5, 0, 0]);
  mesh.indices[mesh.indices.length - 1] = quads * 4 - 1;
  sealMeshBuffers(mesh);
  const received = structuredClone(mesh.buffer, { transfer: [mesh.buffer] });
  assert.equal(mesh.buffer.byteLength, 0);
  const result = readMeshBuffers(received, quads);
  assert.equal(result.positions.buffer, received);
  assert.equal(result.indices.buffer, received);
  assert.equal(result.indices.BYTES_PER_ELEMENT, width);
  assert.equal(result.indices.at(-1), quads * 4 - 1);
  assert.deepEqual(result.bounds, { min: [-.5, 0, 0], max: [0, 0, 0] });
}

const mesh = allocateMeshBuffers(1);
const corruptOffset = mesh.buffer.slice();
new Uint32Array(corruptOffset, 0, 9)[3] += 4;
assert.throws(() => readMeshBuffers(corruptOffset, 1), /layout/);
assert.throws(() => readMeshBuffers(mesh.buffer.slice(0, -2), 1), /layout/);
assert.throws(() => readMeshBuffers(mesh.buffer, 0), /header/);

mesh.indices[0] = 4;
assert.throws(() => readMeshBuffers(mesh.buffer, 1), /index/);
mesh.indices[0] = 0;
mesh.positions[0] = .5;
assert.throws(() => readMeshBuffers(mesh.buffer, 1), /bounds/);

const data = { positions: [...mesh.positions], normals: [...mesh.normals], colors: [...mesh.colors],
  materialIds: [9], indices: [0, 1, 2, 0, 2, 3] };
const packed = packMeshBuffers(data);
assert.deepEqual([...packed.indices], [0, 2, 1, 0, 3, 2]);
assert.deepEqual(data.indices, [0, 1, 2, 0, 2, 3]);
data.indices[5] = 65_536;
assert.throws(() => packMeshBuffers(data), /index/);
console.log('PASS terrain mesh buffer ownership, bounds, layout, winding, and 16/32-bit index boundary');
