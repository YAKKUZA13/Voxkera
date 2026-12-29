import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { buildGame, sha } from './regression-build.mjs';
import { installGpuCounters } from '../instance-gl-counters.mjs';

const [out, task = 'stage', pairs = '2', device = 'software'] = process.argv.slice(2);
assert(
  out &&
    process.env.ARPG_ROOT &&
    ['stage', 'boss', 'proof', 'boss-proof'].includes(task) &&
    ['software', 'hardware'].includes(device) &&
    Number.isInteger(+pairs) &&
    +pairs >= 1 &&
    +pairs <= 20,
  'ARPG_ROOT=... node scripts/runtime-compiler/regression-run.mjs NEW_DIR [stage|proof|boss|boss-proof] [PAIRS] [software|hardware]',
);
const game = resolve(process.env.ARPG_ROOT);
const proof = task.includes('proof'),
  boss = task.startsWith('boss');
const cases = boss ? ['5-Astra', '6-Astra'] : ['S1', 'S2', 'S3'];
const flags = {
  bounds: 'affine',
  snapshotTransport: 'transfer',
  animationPose: 'borrowed',
  shaderDefines: 'reuse',
  snapshotDecode: 'share-unchanged',
  architectureGeometry: 'typed',
  pavingResidency: 'eager',
  seconds: 10,
};
const params = [
  {
    enemies: 100,
    props: 1000,
    resolution: 720,
    animation: 'full',
    visible: 100,
    terrain: 'static',
  },
  {
    enemies: 300,
    props: 1000,
    resolution: 720,
    animation: 'full',
    visible: 100,
    terrain: 'static',
  },
  {
    enemies: 1000,
    props: 10000,
    resolution: 1440,
    animation: 'partial',
    visible: 25,
    terrain: 'mass',
  },
];
mkdirSync(out);
const save = (file, data) =>
  writeFileSync(join(out, file + '.json'), JSON.stringify(data, null, 2) + '\n');
const { files, manifest } = await buildGame(game, boss);
const browser = await chromium.launch({
  args: [
    '--disable-dev-shm-usage',
    '--enable-precise-memory-info',
    ...(device === 'software' ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : []),
  ],
});
const git = (cwd) => execFileSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8' }).trim();
const report = {
  task,
  pairs: +pairs,
  device,
  browser: browser.version(),
  game: git(game),
  engine: git('.'),
  manifest,
  runs: [],
};
save('manifest', report);
async function run(id, block, arm) {
  const index = cases.indexOf(id);
  const query = new URLSearchParams({
    ...params[index],
    ...flags,
    ...(proof ? { proof: 1, clock: 'coupled' } : {}),
  });
  const height = boss ? 720 : params[index].resolution;
  const page = await browser.newPage({
    viewport: { width: boss ? 960 : Math.round((height * 16) / 9), height },
  });
  const errors = [];
  const label = [id, block, arm].join('-');
  const record = { id, block, arm, label, errors };
  report.runs.push(record);
  try {
    page.on('pageerror', (e) => {
      errors.push(e.message);
      console.error(e.message);
    });
    page.on('console', (m) => {
      if (m.type() === 'error') console.error(m.text().slice(0, 250));
    });
    if (proof) await page.addInitScript(installGpuCounters, { canvasId: null });
    await page.addInitScript((value) => {
      window.rcCandidate = value;
      window.rcModels = [];
    }, arm === 'candidate');
    await page.route('**/*', (route) => {
      const name = new URL(route.request().url()).pathname;
      const body = files[name];
      if (!body) return route.abort();
      return route.fulfill({
        body,
        contentType: name.endsWith('.html')
          ? 'text/html'
          : name.endsWith('.css')
            ? 'text/css'
            : 'text/javascript',
      });
    });
    await page.goto('https://rc06.invalid/scalability.html?' + query, { timeout: 90000 });
    let result;
    if (boss) {
      const input = readFileSync('research/ai-native/boss-lab/' + id[0] + '-astra/first.json');
      record.source = sha(input);
      const { images, combat } = await page.evaluate(
        (recipe) => window.reviewBoss(recipe),
        JSON.parse(input),
      );
      result = {
        ...combat,
        images,
        cleanup: { ...combat.remaining, geometries: combat.geometries, glBytes: combat.glBytes },
      };
    } else {
      await page.waitForFunction(
        () => window.pathOfBydloScalability?.result || window.pathOfBydloScalabilityError,
        null,
        { timeout: 150000, polling: 500 },
      );
      result = await page.evaluate(() => window.pathOfBydloScalability?.result);
      assert(result, 'Missing result');
    }
    result.models = await page.evaluate(() => window.rcModels);
    for (const [k, png] of Object.entries(result.images ?? {}))
      writeFileSync(join(out, label + '-' + k + '.png'), Buffer.from(png, 'base64'));
    result.shots = Object.keys(result.images ?? {});
    delete result.images;
    save(label, result);
    record.hardware = result.hardware;
    assert.equal(
      /swiftshader|llvmpipe|software|lavapipe|basic render/i.test(result.hardware.renderer),
      device === 'software',
      'Unexpected graphics backend',
    );
    assert.equal(result.size[1], height);
    assert.deepEqual(errors, []);
    assert(result.models.length > 0);
    record.complete = true;
    console.log(
      label,
      result.frame ?? result.frames?.length ?? result.samples.map((s) => [s.drawCalls, s.babylon]),
      result.cleanup,
      result.simulatedTicks,
    );
  } catch (e) {
    record.failure = String(e);
    console.error(label, e.message);
    process.exitCode = 1;
  } finally {
    save('manifest', report);
    await page.close();
  }
}
try {
  for (let block = 0; block < +pairs; block++) {
    for (const id of block % 2 ? [...cases].reverse() : cases) {
      for (const arm of (block + cases.indexOf(id)) % 2
        ? ['candidate', 'baseline']
        : ['baseline', 'candidate']) {
        await run(id, block, arm);
        if (!report.runs.at(-1).complete && !report.runs.some((r) => r.complete))
          throw new Error('Initial setup failed. See manifest.');
      }
    }
  }
} finally {
  await browser.close();
}
