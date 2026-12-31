import assert from 'node:assert/strict';
import { readFileSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { preview } from 'vite';
import { chromium } from 'playwright';
import { compareEdit } from '../research/geometry/compiler.mjs';

const out = resolve(process.argv[2] ?? 'artifacts/geometry-3-3/studio');
mkdirSync(out, { recursive: true });
const server = await preview({
  root: resolve('examples/character'),
  configFile: false,
  logLevel: 'silent',
  preview: { host: '127.0.0.1', port: 0, strictPort: true, open: false },
});
let browser, page;
try {
  browser = await chromium.launch({
    executablePath: process.env.TOWER_CHROME,
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  });
  page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
  const errors = [];
  page.on('pageerror', (e) => {
    errors.push(e.message);
    console.error(e.message);
  });
  page.setDefaultTimeout(45000);
  page.on('console', (m) => {
    if (m.type() === 'error') console.log(m.text());
  });
  page.on('requestfailed', (r) => console.log(r.url()));
  const el = (id) => page.locator('#' + id);
  const wait = (id) =>
    page.waitForFunction((id) => document.querySelector('#' + id).matches(':enabled'), id);
  const hash = () => el('editor-source-hash').inputValue();
  const change = async (fn) => {
    const old = await hash();
    await fn();
    await page.waitForFunction(
      (old) => document.querySelector('#editor-source-hash').value !== old,
      old,
    );
  };
  const save = async (id) => {
    const event = page.waitForEvent('download');
    await wait(id);
    await el(id).click();
    const file = await event;
    const path = join(out, file.suggestedFilename());
    await file.saveAs(path);
    return readFileSync(path, 'utf8');
  };
  await page.goto(
    'http://127.0.0.1:' + server.httpServer.address().port + '/?review=neutral-v1&studio-test=1',
    { waitUntil: 'networkidle' },
  );
  await page.waitForFunction(() => document.body.dataset.characterReady === 'warden');
  await page.click('[data-open-tool="source"]');
  await page.click('[data-open-page="source-geometry"]');
  const initial = await hash();
  await el('geometry-import').setInputFiles('research/geometry/modifiers/spikes.json');
  await wait('geometry-apply');
  assert.match(await el('geometry-report').innerText(), /19 boxes/);
  assert.equal(await hash(), initial);
  await change(() => el('geometry-apply').click());
  const first = await hash();
  const tip = page.locator('[data-param="tip"]');
  await wait('geometry-save');
  await tip.fill('21');
  await el('geometry-cost').click();
  await page.waitForFunction(() =>
    document.querySelector('#geometry-report').textContent.includes('ParameterRange'),
  );
  assert(await el('geometry-apply').isDisabled());
  assert.equal(await hash(), first);
  await el('geometry-import').setInputFiles('research/geometry/modifiers/spikes.json');
  await wait('geometry-save');
  await tip.fill('17');
  assert(await el('geometry-save').isDisabled());
  await el('geometry-cost').click();
  await wait('geometry-apply');
  await change(() => el('geometry-apply').click());
  const second = await hash();
  await change(() => el('character-undo').click());
  assert.equal(await hash(), first);
  await wait('geometry-save');
  assert.equal(await tip.inputValue(), '16');
  await change(() => el('character-redo').click());
  assert.equal(await hash(), second);
  await wait('geometry-save');
  assert.equal(await tip.inputValue(), '17');
  const source = await save('geometry-save'),
    edit = await save('geometry-edit'),
    baked = await save('geometry-export');
  assert.equal(JSON.parse(source).edit, edit);
  assert(
    (await compareEdit(readFileSync('tests/fixtures/warden.json', 'utf8'), edit, baked)).exact,
  );
  assert.deepEqual(JSON.parse(await save('character-export')), JSON.parse(baked));
  await page.screenshot({ path: join(out, 'studio.png') });
  await change(() => el('character-import').setInputFiles('research/geometry/revolve/plinth.json'));
  const other = await hash();
  const open = (text) =>
    el('geometry-open').setInputFiles({
      name: 'source.geometry.json',
      mimeType: 'application/json',
      buffer: Buffer.from(text),
    });
  await open(JSON.stringify({ ...JSON.parse(source), base: JSON.parse(source).base + ' ' }));
  await page.waitForFunction(() =>
    document.querySelector('#editor-errors').textContent.includes('StaleSource'),
  );
  assert.equal(await hash(), other);
  await change(() => open(source));
  assert.equal(await hash(), second);
  assert.equal(await save('geometry-export'), baked);
  await change(() => el('character-undo').click());
  assert.equal(await hash(), initial);
  await el('geometry-import').setInputFiles('research/geometry/modifiers/arcade.json');
  await page.waitForFunction(() =>
    document.querySelector('#geometry-report').textContent.includes('StaleSource'),
  );
  assert(await el('geometry-apply').isDisabled());
  await el('geometry-controls').locator('summary').click();
  const kinds = await el('geometry-kind')
    .locator('option')
    .evaluateAll((opts) => opts.map((o) => o.value));
  assert.equal(kinds.length, 10);
  for (const kind of kinds) {
    await el('geometry-kind').selectOption(kind);
    await el('geometry-bind').click();
    await wait('geometry-apply');
    assert.match(await el('geometry-report').innerText(), /replacement voxels/);
  }
  await page.setViewportSize({ width: 390, height: 820 });
  assert(await el('tool-panel-source').evaluate((e) => e.scrollWidth <= e.clientWidth + 1));
  await page.screenshot({ path: join(out, 'mobile.png') });
  await page.setViewportSize({ width: 1440, height: 960 });
  await change(() =>
    el('character-import').setInputFiles('research/ai-native/boss-lab/5-astra/first.json'),
  );
  await el('geometry-import').setInputFiles('research/geometry/queen/hook.json');
  await wait('geometry-apply');
  await change(() => el('geometry-apply').click());
  await wait('geometry-save');
  const queen = await save('geometry-export');
  assert(
    (
      await compareEdit(
        readFileSync('research/ai-native/boss-lab/5-astra/first.json', 'utf8'),
        readFileSync('research/geometry/queen/hook.json', 'utf8'),
        queen,
      )
    ).exact,
  );
  assert((await save('character-export')).length <= 1_000_000);
  await page.screenshot({ path: join(out, 'queen.png') });
  await change(() =>
    el('character-import').setInputFiles('research/ai-native/boss-lab/6-astra/first.json'),
  );
  assert.equal(JSON.parse(await save('character-export')).parts.length, 118);
  assert.deepEqual(errors, []);
  console.log(
    'PASS Studio geometry, preview, history, conflicts, separate downloads, reopen and Astra',
  );
} catch (e) {
  if (page) {
    console.error(
      await page.evaluate(() =>
        ['geometry-report', 'character-errors', 'editor-errors', 'character-validation'].map(
          (id) => document.getElementById(id)?.textContent,
        ),
      ),
    );
    await page.screenshot({ path: join(out, 'failure.png') });
  }
  throw e;
} finally {
  await browser?.close();
  await new Promise((done) => server.httpServer.close(done));
}
