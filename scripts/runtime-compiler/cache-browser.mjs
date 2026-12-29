import { chromium } from 'playwright';
import { createRequire } from 'node:module';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { bosses } from './fixtures.mjs';
const { build } = createRequire(new URL('../../packages/voxel-babylon/package.json', import.meta.url))(
  'esbuild',
);
const [out, repeats = '3'] = process.argv.slice(2);
assert(
  out && process.env.ARPG_ROOT && Number.isInteger(+repeats) && +repeats > 0,
  'Usage: ARPG_ROOT=... node scripts/runtime-compiler/cache-browser.mjs NEW_DIR [REPEATS]',
);
mkdirSync(out);
const fixtures = bosses(process.env.ARPG_ROOT);
const script = (
  await build({
    entryPoints: ['scripts/runtime-compiler/cache-capture.mjs'],
    bundle: true,
    format: 'esm',
    write: false,
    target: 'es2022',
  })
).outputFiles[0].text;
const browser = await chromium.launch({
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-dev-shm-usage'],
});
const summary = { browser: browser.version(), backend: 'SwiftShader', repeats: +repeats, cases: [] };
try {
  for (const name of ['5-Astra', '6-Astra']) {
    const dir = join(out, name),
      item = fixtures[name];
    const artifact = JSON.parse(
      execFileSync(
        process.execPath,
        ['scripts/runtime-compiler/precompile.mjs', item.file, dir, 'lod'],
        { encoding: 'utf8' },
      ),
    );
    assert.equal(artifact.sourceSha256, item.sha256);
    const page = await browser.newPage();
    try {
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      // In-memory secure origin for Web Crypto and the actual packaged module worker.
      const paths = {
        '/': [
          'text/html',
          '<canvas width="512" height="512"></canvas><script type="module" src="/test.js"></script>',
        ],
        '/test.js': ['text/javascript', script],
        '/source': ['application/json', readFileSync(item.file)],
        '/packet': ['application/octet-stream', readFileSync(join(dir, artifact.file))],
        '/worker.js': [
          'text/javascript',
          readFileSync('packages/voxel-babylon/dist/runtime-model-worker.js'),
        ],
      };
      await page.route('**/*', (route) => {
        const [contentType, body] = paths[new URL(route.request().url()).pathname] ?? [];
        return body ? route.fulfill({ body, contentType }) : route.abort();
      });
      await page.goto('https://rc04.invalid/');
      const { rows, images } = await page.evaluate(
        (args) => window.capture(...args),
        [artifact, +repeats],
      );
      assert.deepEqual(errors, []);
      for (const [mode, frames] of Object.entries(images)) {
        for (const [label, png] of Object.entries(frames)) {
          writeFileSync(join(dir, mode + '-' + label + '.png'), Buffer.from(png, 'base64'));
          assert(png === images.direct[label], name + ' ' + mode + ' ' + label + ' pixels');
        }
      }
      assert.equal(Object.keys(images).length, 6);
      for (const r of rows) {
        assert.deepEqual(r.triangles, rows[0].triangles);
        assert.deepEqual(r.footprint, rows[0].footprint);
      }
      const median = (a) => a.sort((x, y) => x - y)[Math.floor(a.length / 2)];
      const readyMs = Object.fromEntries(
        [...new Set(rows.map((r) => r.mode))].map((mode) => [
          mode,
          median(rows.filter((r) => r.mode === mode).map((r) => r.readyMs)),
        ]),
      );
      summary.cases.push({ name, artifact, readyMs, rows });
      writeFileSync(join(out, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
      console.log(name, readyMs, artifact.bytes);
    } finally {
      await page.close();
    }
  }
} finally {
  await browser.close();
}
