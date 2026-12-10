import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { parseArgs } from 'node:util';
import { build, preview } from 'vite';
import { chromium } from 'playwright';

const root = fileURLToPath(new URL('../..', import.meta.url));
const { values } = parseArgs({ options: { 'wasm-dir': { type: 'string' } } });
const extended = values['wasm-dir'] !== undefined;
const out = resolve(root, 'artifacts/stage-iii', extended ? 'backend-comparison-extended' : 'backend-comparison');
const publicDir = extended ? resolve(values['wasm-dir']) : resolve(root, 'research/h32/results/scalar');
const modules = extended ? ['scalar/v05_bg.wasm', 'simd/v05_bg.wasm', 'rayon/v05_bg.wasm'] : ['v05_bg.wasm'];
const moduleHashes = Object.fromEntries(await Promise.all(modules.map(async file =>
  [file, createHash('sha256').update(await readFile(resolve(publicDir, file))).digest('hex')])));
const headers = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' };
const config = {
  root, configFile: false, logLevel: 'error',
  publicDir,
  build: { outDir: resolve(out, 'bundle'), emptyOutDir: true, target: 'es2022',
    rollupOptions: { input: resolve(root, 'research/stage-iii/backends.html') } },
};
await build(config);
const site = await preview({ ...config, preview: { host: '127.0.0.1', port: 0, headers } });
let browser;
try {
  browser = await chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : undefined,
    args: process.platform === 'win32' ? ['--use-angle=d3d11'] : [] });
  const page = await browser.newPage();
  page.on('pageerror', error => console.error(error));
  await page.goto(`http://127.0.0.1:${site.httpServer.address().port}/research/stage-iii/backends.html${extended ? '?extended' : ''}`);
  await page.waitForFunction(() => window.stageThreeBackends);
  const backends = await page.evaluate(() => window.stageThreeBackends);
  const routes = ['typescript', 'worker-transfer', 'worker-shared', 'wasm-scalar'];
  if (extended) routes.push('wasm-simd', 'wasm-rayon');
  assert.ok(routes.every(id => backends.some(backend => id === backend.id && backend.available)));
  const rows = [];
  let hashes;
  for (let block = 0; block < 7; block++) {
    const shift = block % routes.length;
    for (const id of [...routes.slice(shift), ...routes.slice(0, shift)]) {
      const result = await page.evaluate(id => window.benchmarkBackend(id), id);
      assert.equal(result.meshes, 0);
      assert.equal(result.active, 0);
      assert.equal(result.timings.backend, id);
      if (id.startsWith('wasm-')) assert.ok(result.timings.kernel.dispatches > 0);
      hashes ??= result.hashes;
      assert.deepEqual(result.hashes, hashes);
      rows.push({ block, id, ...result });
    }
  }
  assert.deepEqual(await page.evaluate(() => window.disposeBackendBenchmark()), { workers: 0 });
  await mkdir(out, { recursive: true });
  await writeFile(resolve(out, 'results.json'), JSON.stringify({ browser: browser.version(), moduleHashes, backends, rows }, null, 2));
  console.log(`PASS ${rows.length} end-to-end trials with exact Babylon geometry parity and resource cleanup`);
} finally {
  await browser?.close();
  await new Promise(resolve => site.httpServer.close(resolve));
}
