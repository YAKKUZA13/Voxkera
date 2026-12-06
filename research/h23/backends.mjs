import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { clipChunk, greedyChunk, meshChunk } from '../../examples/terrain/src/mesh.ts';
import { meshGreedy } from '../../packages/voxel-core/src/voxel-greedy.ts';

export const typescriptBackend = {
  id: 'ts-terrain',
  mesh: (input, generation) => ({ geometry: meshChunk(input).geometry, generation, path: 'typescript' }),
  close() {},
};

export async function wasmBackend(artifact, variant = 'scalar') {
  const { default: initialize, MaskKernel, wasm_memory: getMemory } = await import(
    pathToFileURL(path.join(artifact, 'v05.js')).href);
  const module = readFileSync(path.join(artifact, 'v05_bg.wasm'));
  await initialize({ module_or_path: module });
  const sha256 = createHash('sha256').update(module).digest('hex');
  const kernel = new MaskKernel();
  const memory = getMemory();
  const buildMetadata = path.join(artifact, 'build.json');
  const build = existsSync(buildMetadata) ? JSON.parse(readFileSync(buildMetadata, 'utf8')) : null;
  if (build && build.wasmSha256 !== sha256) throw new Error('V05 artifact differs from its build manifest');
  return {
    id: `v05-wasm-${variant}`,
    sha256,
    build,
    mesh(input, generation) {
      let kernelUsed = false;
      const denseKernel = ({ cells, metadata, size, flat }) => {
        kernelUsed = true;
        if (!kernel.reserve(cells.length, metadata.length)) throw new Error('V05 input reserve failed');
        new Uint32Array(memory.buffer, kernel.cells_ptr(), cells.length).set(cells);
        new Float64Array(memory.buffer, kernel.palette_ptr(), metadata.length).set(metadata);
        if (!kernel.build(...size, flat)) throw new Error('V05 input rejected');
        return new Uint32Array(memory.buffer, kernel.output_ptr(), kernel.output_words()).slice();
      };
      const { raw } = greedyChunk(input, undefined, (voxels, flat) => meshGreedy(voxels, flat, { denseKernel }));
      return {
        geometry: clipChunk(raw, input.origin, input.side),
        generation,
        path: kernelUsed ? `rust-wasm-${variant}` : 'typescript-fallback',
      };
    },
    close() { kernel.free(); },
  };
}
