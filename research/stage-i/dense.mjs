import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { chromium } from 'playwright';
import { build, preview } from 'vite';

const out = resolve(process.argv[2] ?? 'artifacts/stage-i/dense');
mkdirSync(out, { recursive: true });
const root = resolve('research/stage-i');
const options = { root, configFile: false, logLevel: 'error',
  build: { outDir: join(out, 'bundle'), emptyOutDir: false, rollupOptions: { input: join(root, 'dense.html') } } };
await build(options);
const server = await preview({ ...options, preview: { host: '127.0.0.1', port: 0 } });
const browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--use-angle=d3d11'] });
const rows = [];
try {
  const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/dense.html`);
  const result = await page.evaluate(async () => [
    await window.runDense(25, 'clone', 5), await window.runDense(25, 'instance', 5),
  ]);
  assert.ok(result[0].visible && result[1].visible && result[1].native === 25, JSON.stringify(result));
  assert.equal(result[0].pixels, result[1].pixels, 'Rendered pixels differ');
  for (let block = 0; block < 7; block++) {
    for (const count of [300, 1000]) {
      for (const variant of (block % 2 ? ['instance', 'clone'] : ['clone', 'instance'])) {
        const row = await page.evaluate(({ count, variant }) => window.runDense(count, variant), { count, variant });
        assert.ok(row.visible && row.native === (variant === 'instance' ? count : 0));
        rows.push({ block, ...row });
      }
    }
    console.log(`Dense block ${block + 1}/7`);
  }
  writeFileSync(join(out, 'trials.json'), JSON.stringify({ browser: browser.version(), oracle: result, rows }, null, 2));
} finally {
  await browser.close();
  await new Promise(resolve => server.httpServer.close(resolve));
}
