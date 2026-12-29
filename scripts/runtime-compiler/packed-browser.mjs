import { chromium } from 'playwright';
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { fixture } from './fixtures.mjs';
const { build } = createRequire(
  new URL('../../packages/voxel-babylon/package.json', import.meta.url),
)('esbuild');
const [out] = process.argv.slice(2);
assert(
  out && process.env.ARPG_ROOT,
  'Usage: ARPG_ROOT=... node scripts/runtime-compiler/packed-browser.mjs NEW_DIR',
);
mkdirSync(out);
const mob = fixture(join(process.env.ARPG_ROOT, 'assets/characters/crypt-channeler.json'));
const script = (
  await build({
    entryPoints: ['scripts/runtime-compiler/packed-capture.mjs'],
    bundle: true,
    format: 'esm',
    write: false,
    target: 'es2022',
  })
).outputFiles[0].text;
const browser = await chromium.launch({
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-dev-shm-usage'],
});
const report = {
  browser: browser.version(),
  backend: 'SwiftShader',
  mob: mob.recipe.id,
  sha256: mob.sha256,
  cases: [],
  comparisons: [],
};
try {
  for (const n of [null, 5, 6]) {
    const boss = n && fixture('research/ai-native/boss-lab/' + n + '-astra/first.json');
    const modes = n
      ? ['lod-objects', 'lod-packed', 'lod-fallback']
      : ['objects', 'packed', 'rigid-packed', 'lod-objects', 'lod-packed'];
    const controls = {};
    for (const mode of modes) {
      const page = await browser.newPage();
      const paths = {
        '/': [
          'text/html',
          '<canvas width="512" height="512"></canvas><script type="module" src="/test.js"></script>',
        ],
        '/test.js': ['text/javascript', script],
        '/mob': ['application/json', readFileSync(mob.file)],
      };
      if (boss) paths['/boss'] = ['application/json', readFileSync(boss.file)];
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await page.route('**/*', (route) => {
        const [contentType, body] = paths[new URL(route.request().url()).pathname] ?? [];
        return body ? route.fulfill({ body, contentType }) : route.abort();
      });
      await page.goto('https://rc05.invalid/');
      const { images, ...result } = await page.evaluate(
        (args) => window.capture(...args),
        [mode, n],
      );
      assert.deepEqual(errors, []);
      const label = (n ?? 'crowd') + '-' + mode;
      console.log(
        label,
        result.rows.map((r) => [r.label, r.calls, r.bytes]),
      );
      for (const [name, image] of Object.entries(images))
        writeFileSync(join(out, label + '-' + name + '.png'), Buffer.from(image, 'base64'));
      const key = mode.startsWith('lod') ? 'lod' : 'base';
      if (mode.endsWith('objects')) controls[key] = { images, result };
      else {
        const control = controls[key];
        assert.deepEqual(
          control.result.rows.map((r) => r.triangles),
          result.rows.map((r) => r.triangles),
        );
        const diffs = await page.evaluate(
          async ([a, b]) => {
            async function pixels(png) {
              const image = new Image();
              image.src = 'data:image/png;base64,' + png;
              await image.decode();
              const c = document.createElement('canvas');
              c.width = c.height = 512;
              const ctx = c.getContext('2d');
              ctx.drawImage(image, 0, 0);
              return ctx.getImageData(0, 0, 512, 512).data;
            }
            return Promise.all(
              Object.keys(a).map(async (name) => {
                const x = await pixels(a[name]),
                  y = await pixels(b[name]);
                let changed = 0,
                  foreground = 0;
                for (let i = 0; i < x.length; i += 4) {
                  if (x[i] !== x[0] || x[i + 1] !== x[1] || x[i + 2] !== x[2]) foreground++;
                  if (x[i] !== y[i] || x[i + 1] !== y[i + 1] || x[i + 2] !== y[i + 2]) changed++;
                }
                return { name, changed, foreground };
              }),
            );
          },
          [control.images, images],
        );
        console.log(diffs);
        report.comparisons.push({ label, diffs });
        assert(diffs.every((d) => d.foreground > 1000 && d.changed === 0));
      }
      if (!n && mode.includes('packed')) {
        const [a, b, c, still, hit] = result.rows;
        assert.deepEqual([a.groups, b.groups, c.groups], [1, 1, 2]);
        assert(b.bytes === c.bytes && !still.bytes);
        assert(c.calls < controls[key].result.rows[2].calls);
        if (key === 'lod' || mode.includes('rigid')) assert(hit.bytes <= 2 * c.bytes);
      }
      report.cases.push({ ...result, bossSha256: boss?.sha256 });
      writeFileSync(join(out, 'summary.json'), JSON.stringify(report, null, 2) + '\n');
      await page.close();
    }
  }
} finally {
  await browser.close();
}
