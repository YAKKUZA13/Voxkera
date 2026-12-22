import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdir, readFile, writeFile, unlink } from 'node:fs/promises';
import { relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync, gzipSync } from 'node:zlib';

const report = fileURLToPath(new URL('./', import.meta.url));
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const releaseFiles = new Map();
const archives = new Map();
const raw = resolve(report, 'raw');
for (const name of (await readdir(raw, { recursive: true, withFileTypes: true }))
  .filter(entry => entry.isFile()).map(entry => resolve(entry.parentPath, entry.name)).sort()) {
  const path = relative(report, name).replaceAll('\\', '/');
  if (!/^raw\/r1[123][-/]/.test(path)) continue;
  const original = await readFile(name);
  if (/\.(heapprofile|cpuprofile|map)$/.test(path)) {
    const compressed = gzipSync(original, { level: 5 });
    const sourceSha256 = digest(original);
    await writeFile(`${name}.gz`, compressed);
    assert.equal(digest(gunzipSync(await readFile(`${name}.gz`))), sourceSha256);
    await unlink(name);
    archives.set(`${path}.gz`, { path: `${path}.gz`, sourceBytes: original.byteLength, sourceSha256 });
    releaseFiles.set(`${path}.gz`, { path: `${path}.gz`, bytes: compressed.byteLength, sha256: digest(compressed) });
  } else {
    if (/\.(heapprofile|cpuprofile|map)\.gz$/.test(path)) {
      const source = gunzipSync(original);
      archives.set(path, { path, sourceBytes: source.byteLength, sourceSha256: digest(source) });
    }
    releaseFiles.set(path, { path, bytes: original.byteLength, sha256: digest(original) });
  }
}
const manifestPath = resolve(report, 'manifest.json');
const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
manifest.inputsSha256.gameFollowupPatch = digest(await readFile(resolve(report, 'game-followup.patch')));
manifest.followUp = { profiles: [...archives.values()], artifacts: [...releaseFiles.values()] };
await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
