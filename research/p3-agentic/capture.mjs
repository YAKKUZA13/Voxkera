import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { build, preview } from 'vite';
import { corpus, directory, variants } from './protocol.mjs';
import { resultsRoot } from './result-path.mjs';

const phase = process.argv[2];
assert.ok(['calibration', 'held-out'].includes(phase));
const output = join(resultsRoot, phase);
await mkdir(resultsRoot, { recursive: true });
await mkdir(output);
const git = args => execFileSync('git', args, { cwd: directory, encoding: 'utf8' }).trim();
const revision = { commit: git(['rev-parse', 'HEAD']), dirty: Boolean(git(['status', '--porcelain'])) };
const config = {
  root: directory, configFile: false, logLevel: 'error',
  build: { target: 'chrome149', minify: false, rollupOptions: { input: join(directory, 'capture.html') } },
  preview: { host: '127.0.0.1', port: 0 },
};
await build(config);
const site = await preview(config);
const target = `http://127.0.0.1:${site.httpServer.address().port}/capture.html`;
let browser;
try {
  browser = await chromium.launch({ channel: 'chrome', executablePath: process.env.VOXKERA_CHROME,
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const cases = corpus(phase);
  for (const [index, row] of cases.entries()) {
    const reports = {}, reference = {};
    for (const variant of variants.map((_, offset) => variants[(index + offset) % variants.length])) {
      const page = await browser.newPage({ viewport: { width: 900, height: 600 }, deviceScaleFactor: 1 });
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      try {
        await page.exposeBinding('p3DriveInput', () => page.keyboard.press('KeyD'));
        await page.goto(target);
        await page.waitForFunction(() => window.p3Capture);
        const sample = await page.evaluate(args => window.p3Capture(args), { ...row, scenario: row.family, variant, revision });
        reports[variant] = sample.report;
        reference[variant] = sample.reference;
        assert.deepEqual(errors, []);
      } finally { await page.context().close(); }
    }
    assert.deepEqual(reference.incident.checksum, reference.baseline.checksum);
    assert.deepEqual(reference.recovery.checksum, reference.baseline.checksum);
    assert.ok(Object.values(reference).every(sample => sample.sceneRestored));
    await writeFile(join(output, `${row.id}.json`), JSON.stringify({ ...row, reports, reference }, null, 2));
    console.log(`${phase} ${index + 1}/${cases.length} ${row.id}`);
  }
  await writeFile(join(output, 'manifest.json'), JSON.stringify({ phase, revision, browser: browser.version(),
    gpu: 'SwiftShader', node: process.version, cases }, null, 2));
} finally {
  try { await browser?.close(); }
  finally { await new Promise(resolve => site.httpServer.close(resolve)); }
}
