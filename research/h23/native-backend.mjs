import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { clipChunk, greedyChunk } from '../../examples/terrain/src/mesh.ts';
import { meshGreedy } from '../../packages/voxel-core/src/voxel-greedy.ts';

function capture(input) {
  let dense;
  greedyChunk(input, undefined, (voxels, flat) => meshGreedy(voxels, flat, { denseKernel(grid) {
    dense = grid;
    return new Uint32Array(0);
  } }));
  return dense;
}

function encode(grid) {
  const { size, cells, metadata, flat } = grid;
  const header = [...size, cells.length, metadata.length, Number(flat)];
  const buffer = Buffer.allocUnsafe(header.length * 4 + cells.length * 4 + metadata.length * 8);
  let offset = 0;
  for (const word of header) offset = buffer.writeUInt32LE(word, offset);
  for (const cell of cells) offset = buffer.writeUInt32LE(cell, offset);
  for (const value of metadata) offset = buffer.writeDoubleLE(value, offset);
  return buffer;
}

function packets(binary, grids) {
  if (!grids.length) return [];
  const count = Buffer.alloc(4);
  count.writeUInt32LE(grids.length);
  const input = Buffer.concat([count, ...grids.map(encode)]);
  const result = spawnSync(binary, [], { input, maxBuffer: 64 * 2 ** 20, timeout: 30_000, windowsHide: true });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`V05 native exited ${result.status}: ${result.stderr.toString('utf8')}`);
  const data = result.stdout;
  let offset = 0;
  const meshes = grids.map(() => {
    const words = data.readUInt32LE(offset);
    offset += 4;
    if (words % 7 || words * 4 > data.length - offset) throw new Error('Invalid H23 native rectangle packet');
    const packet = new Uint32Array(words);
    for (let index = 0; index < words; index++, offset += 4) packet[index] = data.readUInt32LE(offset);
    return packet;
  });
  if (offset !== data.length) throw new Error('Unexpected trailing H23 native output');
  return meshes;
}

export function nativeBackend(binary, inputs) {
  const dense = [];
  for (const input of inputs) {
    const grid = capture(input);
    if (grid) dense.push({ input, grid });
  }
  const rectangles = packets(binary, dense.map(({ grid }) => grid));
  const pending = new WeakMap(dense.map(({ input }, index) => [input, rectangles[index]]));
  const nativeSha256 = createHash('sha256').update(readFileSync(binary)).digest('hex');
  const build = existsSync(binary + '.json') ? JSON.parse(readFileSync(binary + '.json', 'utf8')) : null;
  if (build && build.nativeSha256 !== nativeSha256) throw new Error('V05 native artifact differs from its build manifest');
  return {
    id: 'v05-rust-native',
    nativeSha256,
    build,
    mesh(input, generation) {
      let performed = false;
      const denseKernel = grid => {
        performed = true;
        // A minimized counterexample is outside the normal preloaded fixture list.
        return pending.get(input) ?? packets(binary, [grid])[0];
      };
      const { raw } = greedyChunk(input, undefined, (voxels, flat) => meshGreedy(voxels, flat, { denseKernel }));
      return {
        geometry: clipChunk(raw, input.origin, input.side), generation,
        path: performed ? 'rust-native-scalar' : 'typescript-fallback',
      };
    },
    close() {},
  };
}
