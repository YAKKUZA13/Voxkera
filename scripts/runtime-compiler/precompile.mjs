// CPU-only asset build. Distribute the manifest via a trusted application build.
import assert from 'node:assert/strict';
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { precompileRuntimeModel } from '@voxkera/voxel-babylon';
const [file, dir, mode = 'base', leavesFile] = process.argv.slice(2);
assert(
  file && dir && ['base', 'lod', 'rigid'].includes(mode) && (mode !== 'rigid' || leavesFile),
  'Usage: node scripts/runtime-compiler/precompile.mjs RECIPE NEW_DIR [base|lod|rigid LEAVES.json]',
);
const source = readFileSync(file);
const geometry =
  mode === 'base'
    ? undefined
    : mode === 'lod'
      ? { kind: 'lod' }
      : { kind: 'rigid', leaves: JSON.parse(readFileSync(leavesFile, 'utf8')) };
const start = performance.now();
const artifact = await precompileRuntimeModel(source, { geometry, maxModelBytes: 16 * 1024 * 1024 });
const manifest = {
  geometry: geometry ?? null,
  sourceSha256: createHash('sha256').update(source).digest('hex'),
  sourceBytes: source.length,
  key: artifact.key,
  file: 'model.vxm',
  bytes: artifact.bytes.length,
  sha256: artifact.sha256,
};
mkdirSync(dir);
writeFileSync(join(dir, manifest.file), artifact.bytes, { flag: 'wx' });
writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx' });
console.log(JSON.stringify({ ...manifest, elapsedMs: performance.now() - start }));
