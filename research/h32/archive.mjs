import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { gzipSync, gunzipSync } from 'node:zlib';

const runs = ['profile', 'smoke', 'firefox', 'pilot', 'main', 'fixed', 'input'];
const { values } = parseArgs({
  options: {
    ...Object.fromEntries(runs.map(name => [name, { type: 'string' }])),
    results: { type: 'string', default: 'research/h32/results' },
    manifest: { type: 'boolean' }, verify: { type: 'boolean' },
  },
});
const destination = values.results;
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const read = file => readFileSync(path.join(destination, file));
const interest = ['.json', '.ndjson', '.cpuprofile'];

if (values.verify) {
  const manifest = JSON.parse(read('sha256.json'));
  for (const [file, info] of Object.entries(manifest)) {
    const bytes = read(file);
    assert.equal(sha256(bytes), info.sha256, file);
    assert.equal(bytes.length, info.bytes, file);
    if (info.expandedBytes !== undefined) assert.equal(gunzipSync(bytes).length, info.expandedBytes, file);
  }
  const browserBuild = JSON.parse(read('main/build.json'));
  const cpuBuild = JSON.parse(read('profile/environment.json'));
  assert.equal(sha256(gunzipSync(read('main/page.js.gz'))), browserBuild.bundleSha256);
  assert.equal(sha256(gunzipSync(read('main/page.js.map.gz'))), browserBuild.sourceMapSha256);
  assert.equal(sha256(gunzipSync(read('profile/profile-worker.mjs.gz'))), cpuBuild.bundleSha256);
  assert.equal(sha256(gunzipSync(read('profile/profile-worker.mjs.map.gz'))), cpuBuild.sourceMapSha256);
  console.log(`Verified ${Object.keys(manifest).length} H32 evidence files`);
} else if (values.manifest) {
  const collect = (folder, prefix = '') => readdirSync(folder, { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name)).flatMap(entry => {
      const file = [prefix, entry.name].filter(Boolean).join('/');
      return entry.isDirectory() ? collect(path.join(folder, entry.name), file) : [file];
    });
  const manifest = {};
  for (const file of collect(destination).filter(file => file !== 'sha256.json')) {
    const bytes = read(file);
    manifest[file] = { sha256: sha256(bytes), bytes: bytes.length };
    if (file.endsWith('.gz')) manifest[file].expandedBytes = gunzipSync(bytes).length;
  }
  writeFileSync(path.join(destination, 'sha256.json'), JSON.stringify(manifest, null, 2) + '\n');
} else {
  mkdirSync(destination, { recursive: true });
  for (const run of runs) {
    const source = values[run];
    if (!source) throw new RangeError(`Missing frozen run path: --${run}`);
    const target = path.join(destination, run);
    if (existsSync(target)) throw new Error(`Evidence folder exists: ${target}`);
    mkdirSync(target);
    for (const file of readdirSync(source, { withFileTypes: true })) {
      const extension = path.extname(file.name);
      const keepCpuBuild = run === 'profile' && ['.mjs', '.map'].includes(extension);
      const keepBrowserBuild = run === 'main' && ['page.js', 'page.js.map'].includes(file.name);
      if (!file.isFile() || !(interest.includes(extension) || keepCpuBuild || keepBrowserBuild)) continue;
      const content = readFileSync(path.join(source, file.name));
      const compressed = extension !== '.json';
      writeFileSync(path.join(target, file.name + (compressed ? '.gz' : '')), compressed ? gzipSync(content, { level: 9 }) : content);
    }
  }
  const { wasmProvenance } = JSON.parse(read('main/build.json'));
  const scalar = path.join(destination, 'scalar');
  mkdirSync(scalar);
  for (const [file, expected] of [['v05.js', wasmProvenance.scriptSha256], ['v05_bg.wasm', wasmProvenance.wasmSha256]]) {
    const bytes = readFileSync(path.join(values.main, 'scalar', file));
    assert.equal(sha256(bytes), expected, file);
    writeFileSync(path.join(scalar, file), bytes);
  }
  const { build, rustSourceSha256, scriptSha256 } = wasmProvenance;
  writeFileSync(path.join(scalar, 'build.json'), JSON.stringify({ ...build, rustSourceSha256, scriptSha256 }, null, 2) + '\n');
}
