import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { chromium } from 'playwright';
import { preview } from 'vite';

const { values } = parseArgs({ options: {
  out: { type: 'string', default: 'artifacts/stage-i/terrain' }, native: { type: 'string' },
} });
const out = resolve(values.out);
mkdirSync(out, { recursive: true });
const root = values.native ? resolve(values.native, 'examples/terrain') : resolve('examples/terrain');
const server = await preview({
  root, configFile: false, logLevel: 'error',
  preview: { host: '127.0.0.1', port: 0, headers: {
    'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp',
  } },
});
const browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--use-angle=d3d11'] });
const rows = [];
try {
  const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
  const modes = values.native ? ['webgl', 'webgpu', 'no-adapter'] : ['chunk', 'hybrid'];
  for (let block = 0; block < (values.native ? 1 : 7); block++) {
    for (const mode of (block % 2 ? modes.toReversed() : modes)) {
      const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
      try {
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        if (mode === 'no-adapter') await page.addInitScript(() =>
          Object.defineProperty(navigator, 'gpu', { value: undefined }));
        const query = new URLSearchParams({ 'terrain-benchmark': 1,
          'mesh-backend': 'transfer-packed', 'mesh-workers': 2 });
        if (values.native) query.set('renderer', mode === 'no-adapter' ? 'webgpu' : mode);
        else query.set('mesh-update', mode);
        await page.goto(`${origin}/?${query}`);
        await page.waitForFunction(() => Boolean(window.__voxkeraTerrain), undefined, { timeout: 45000 });
        const row = await page.evaluate(async () => {
          const api = window.__voxkeraTerrain;
          const start = await api.reset('mixed', 32, 417, 8);
          const patches = [];
          for (let i = 0; i < 10; i++) {
            const result = await api.edit([{
              points: [[31, 31, 8 + (i % 4)]], material: 2 + (i + Math.floor(i / 4)) % 2,
            }]);
            patches.push({ latency: result.rendered.end - result.startedAt, dirty: result.dirty });
          }
          const audit = await api.inspect();
          const canvas = document.querySelector('#terrain');
          return { startMs: start.rendered.end - start.startedAt, patches,
            audit, backend: canvas.dataset.renderer ?? 'webgl', fallback: canvas.dataset.rendererFallback };
        });
        assert.deepEqual(errors, []);
        assert.ok(row.patches.every(patch => patch.dirty.length), 'Expected a mutation on every edit');
        if (mode === 'no-adapter') assert.ok(row.backend === 'webgl' && row.fallback);
        rows.push({ block, mode, ...row });
        writeFileSync(join(out, 'trials.json'), JSON.stringify(rows, null, 2));
        console.log(block, mode, row.backend, row.fallback ?? '', row.audit.contentHash);
      } finally { await page.close(); }
    }
    const arms = rows.filter(row => row.block === block);
    for (const row of arms) {
      assert.equal(row.audit.contentHash, arms[0].audit.contentHash);
      assert.deepEqual(row.audit.meshHashes, arms[0].audit.meshHashes);
    }
  }
} finally {
  await browser.close();
  await new Promise(resolve => server.httpServer.close(resolve));
}
