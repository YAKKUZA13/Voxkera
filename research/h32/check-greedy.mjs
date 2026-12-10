import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { createServer } from 'vite';

const root = fileURLToPath(new URL('../..', import.meta.url));
const out = resolve(root, 'artifacts/stage-ii-native');
const server = await createServer({ root, configFile: false, logLevel: 'error',
  server: { host: '127.0.0.1', port: 0, strictPort: true, hmr: false } });
await server.listen();
let browser;
try {
  browser = await chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : undefined,
    args: ['--enable-unsafe-webgpu', ...(process.platform === 'win32' ? ['--use-angle=d3d11'] : [])] });
  const page = await browser.newPage();
  page.on('pageerror', error => console.error(error));
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/research/h32/check-greedy.html`);
  await page.waitForFunction(() => window.runGpuGreedy);
  const result = await page.evaluate(() => window.runGpuGreedy());
  assert.ok(!result.unsupported, 'WebGPU adapter required for the native geometry check');
  await mkdir(out, { recursive: true });
  await writeFile(resolve(out, 'geometry.json'), JSON.stringify({ browser: browser.version(), ...result }, null, 2));
  assert.deepEqual(result.errors, []);
  assert.ok(result.overflow[4] > 0 && result.overflow[1] === 0 && result.overflow[5] === 99);
  for (const { trials } of result.results) for (const { proof } of trials) {
    if (proof) assert.equal(proof.raster.different, 0, JSON.stringify(proof));
  }
  console.log('PASS GPU greedy: full coverage, materials and AO, seam edits, indirect raster parity and overflow suppresses draws');
} finally {
  await browser?.close();
  await server.close();
}
