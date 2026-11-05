import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { preview } from 'vite';
import { chromium } from 'playwright';
import { root } from './lib.mjs';
import { studioLocator } from './studio-test-navigation.mjs';
const output = path.join(root, 'artifacts/ai-native/topology-editor'); fs.mkdirSync(output, { recursive: true });
const server = await preview({ root: path.join(root, 'examples/character'), configFile: false, logLevel: 'silent', preview: { host: '127.0.0.1', port: 0, strictPort: true, open: false } });
let browser, page; const errors = [];
try {
  const chrome = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
  browser = await chromium.launch({ headless: true, executablePath: process.env.TOWER_CHROME || (process.platform === 'win32' && fs.existsSync(chrome) ? chrome : undefined), args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  page = await browser.newPage({ viewport: { width: 1600, height: 1000 } }); page.setDefaultTimeout(10000); page.on('pageerror', e => errors.push(e.message));
  const c = selector => studioLocator(page, selector);
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/?studio-test=1`, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => document.body.dataset.characterReady === 'warden');
  await c('#character-fixture').selectOption('copper-owl'); await page.waitForFunction(() => document.body.dataset.characterReady === 'copper-owl');
  const hash = () => c('#editor-source-hash').inputValue(), source = async () => JSON.parse(await c('#character-json').inputValue());
  const revision = () => page.evaluate(() => Number(document.body.dataset.characterRevision));
  const edit = async id => { const n = await revision(); await c(id).click(); await page.waitForFunction(n => Number(document.body.dataset.characterRevision) > n, n); };
  const initial = await source(), initialHash = await hash();
  await c('#character-part').selectOption('head'); await c('#character-socket').selectOption('head-top');
  await c('#character-clip').selectOption('alert'); await c('#character-time').evaluate(e => { e.value = '.25'; e.dispatchEvent(new Event('input', { bubbles: true })); });
  await c('#attachment-test').check(); await c('#character-equip').click();
  await page.waitForFunction(() => document.body.dataset.equipmentReady === 'rune-sword');
  const aligned = async () => { await page.waitForFunction(() => document.body.dataset.equipmentReady === 'rune-sword'); await page.waitForTimeout(100); const data = await page.evaluate(() => window.__voxkeraStudio()); const error = Math.hypot(...data.socketPosition.map((v, i) => v - data.attachmentAnchor[i])); assert.ok(error < 1e-6); return data.socketPosition; };
  const posedBefore = await aligned();
  async function splitHead() {
    await c('#topology-new-id').fill('head-shell'); await c('#topology-select-all').click();
    const details = page.locator('[data-part-page=split] details'); if (!await details.evaluate(e => e.open)) await details.locator('summary').click();
    await c('#topology-points input[value="head-top"]').check(); await edit('#topology-split');
  }
  await splitHead(); const splitHash = await hash();
  assert.equal(await c('#character-part').inputValue(), 'head-shell'); assert.equal(await c('#character-time').inputValue(), '0.25');
  assert.deepEqual((await source()).clips, initial.clips); assert.equal((await source()).sockets[0].part, 'head-shell');
  const posedAfter = await aligned(); assert.ok(Math.hypot(...posedBefore.map((v, i) => v - posedAfter[i])) < 1e-6);
  await c('#topology-target').selectOption('head'); await edit('#topology-merge'); assert.equal(await hash(), initialHash); await aligned();
  await edit('#character-undo'); assert.equal(await hash(), splitHash); await edit('#character-redo'); assert.equal(await hash(), initialHash);
  await c('#character-part').selectOption('head'); await c('#topology-new-id').fill('bad-split');
  await c('#topology-shapes input[value="4"]').check(); const beforeBad = await revision(); await c('#topology-split').click();
  await page.waitForFunction(() => document.querySelector('#editor-errors').textContent.includes('OverlappingShapes')); assert.equal(await hash(), initialHash); assert.equal(await revision(), beforeBad);
  await c('#topology-target').selectOption('body'); await c('#topology-merge').click();
  await page.waitForFunction(() => document.querySelector('#editor-errors').textContent.includes('IncompatibleAnimation')); assert.equal(await hash(), initialHash);
  await c('#topology-shapes input[value="4"]').uncheck(); await splitHead();
  await c('#character-reset').click(); // Review artifact is the clean rest pose, not the socket test.
  const event = page.waitForEvent('download'); await c('#character-export').click(); const download = await event, bytes = fs.readFileSync(await download.path());
  fs.writeFileSync(path.join(output, 'studio-export-owl.json'), bytes); assert.equal(await hash(), splitHash);
  await page.locator('[data-open-tool=model]').click(); await page.locator('[data-open-page=model-parts]').click(); await page.locator('[data-part-open=merge]').click();
  await page.screenshot({ path: path.join(output, 'split-merge.png') });
  let n = await revision(); await c('#character-import').setInputFiles({ name: 'export.json', mimeType: 'application/json', buffer: bytes }); await page.waitForFunction(n => Number(document.body.dataset.characterRevision) > n, n); assert.equal(await hash(), splitHash);
  await c('#character-part').selectOption('head-shell'); await page.setViewportSize({ width: 390, height: 844 }); await c('#topology-target').selectOption('head');
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  assert.deepEqual(errors, []);
  fs.writeFileSync(path.join(output, 'report.json'), JSON.stringify({ ok: true, originalHash: initialHash, studioExportHash: splitHash, posedBefore, posedAfter, checks: ['shape split with socket transfer', 'exact source restored by merge', 'history and export/reimport', 'posed attachment alignment', 'overlap/independent-motion rejection', 'mobile'], visualApproval: 'not evaluated' }, null, 2) + '\n');
  console.log(`PASS split/merge browser and Studio export: ${output}`);
} catch (e) { if (page) await page.screenshot({ path: path.join(output, 'failure.png') }).catch(() => {}); throw e; }
finally { await browser?.close(); await new Promise(resolve => server.httpServer.close(resolve)); }
