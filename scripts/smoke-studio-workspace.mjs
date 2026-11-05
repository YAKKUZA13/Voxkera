import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { preview } from 'vite';
import { chromium } from 'playwright';
import { root } from './lib.mjs';
const output = path.join(root, 'artifacts/ai-native/studio-workspace'); fs.mkdirSync(output, { recursive: true });
const server = await preview({ root: path.join(root, 'examples/character'), configFile: false, logLevel: 'silent', preview: { host: '127.0.0.1', port: 0, strictPort: true, open: false } });
let browser, page; const errors = [];
try {
  const chrome = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
  browser = await chromium.launch({ headless: true, executablePath: process.env.TOWER_CHROME || (process.platform === 'win32' && fs.existsSync(chrome) ? chrome : undefined), args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  page = await browser.newPage({ viewport: { width: 1600, height: 1000 } }); page.setDefaultTimeout(10000);
  page.on('pageerror', e => errors.push(e.message));
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/?studio-test=1`, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => document.body.dataset.characterReady === 'warden');
  const paint = async () => { const n = await page.evaluate(() => window.__voxkeraDiagnostics().frames); await page.waitForFunction(n => window.__voxkeraDiagnostics().frames > n + 3, n); };
  const tool = async (id, sub) => { await page.locator(`[data-open-tool="${id}"]`).click(); if (sub) await page.locator(`[data-open-page="${sub}"]`).click(); };
  const hash = () => page.locator('#editor-source-hash').inputValue();
  const oldHash = await hash();
  assert.equal(await page.locator('#character-clip').inputValue(), ''); assert.equal(await page.locator('#character-play').isChecked(), false);
  assert.equal(await page.evaluate(() => document.body.dataset.equipmentReady), undefined);
  await paint(); await page.screenshot({ path: path.join(output, 'workspace-warden.png') });
  // The primary controls and each frequent editing tool are reached without scrolling.
  const inView = async selector => {
    const value = await page.locator(selector).evaluate(e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth; });
    assert.ok(value, `Visible without scrolling: ${selector}`);
  };
  for (const size of [{ width: 1600, height: 1000 }, { width: 1280, height: 720 }]) {
    await page.setViewportSize(size);
    for (const selector of ['#recipe-import-action', '#character-export', '#character-undo', '#character-redo', '#character-reset', '#character-play', '#character-time', '#workspace-tools']) await inView(selector);
    for (const [mode, sub, action] of [['model', 'model-transform', '#edit-pivot-apply'], ['model', 'model-shape', '#edit-shape-apply'], ['model', 'model-color', '#edit-palette-apply'], ['model', 'model-socket', '#edit-socket-apply'], ['model', 'model-equipment', '#character-equip'], ['animate', 'animate-key', '#animation-set-key'], ['reference', null, '#review-reference']]) {
      await tool(mode, sub); await inView(action);
      assert.equal(await page.locator('.tool-panel:not([hidden])').evaluate(e => e.scrollTop), 0);
    }
    assert.equal(await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight + 1 && document.documentElement.scrollWidth <= innerWidth + 1), true);
  }
  await page.setViewportSize({ width: 1600, height: 1000 });
  // Test the reported screenshot's actual asset in its authored, centered rest pose.
  await page.locator('#character-fixture').selectOption('copper-owl'); await page.waitForFunction(() => document.body.dataset.characterReady === 'copper-owl');
  await page.locator('#character-part').selectOption('head'); await tool('model', 'model-equipment');
  assert.equal(await page.locator('#character-equip').isDisabled(), true);
  assert.match(await page.locator('#attachment-note').textContent(), /not a verified hand mount/);
  const owlHash = await hash(), baseline = await page.evaluate(() => window.__voxkeraStudio().socketPosition);
  await page.locator('#attachment-test').check(); await page.locator('#character-equip').click();
  await page.waitForFunction(() => document.body.dataset.equipmentReady === 'rune-sword');
  await page.locator('#character-clip').selectOption('alert');
  await page.locator('#character-time').evaluate(e => { e.value = '.25'; e.dispatchEvent(new Event('input', { bubbles: true })); });
  await page.locator('#character-show-sockets').check();
  await tool('model', 'model-transform');
  await page.locator('#character-explode').evaluate(e => { e.value = '.5'; e.dispatchEvent(new Event('input', { bubbles: true })); });
  await paint();
  await page.locator('#character-reset').click(); await paint();
  assert.equal(await hash(), owlHash, 'Reset preview never rewrites source');
  assert.equal(await page.locator('#character-clip').inputValue(), ''); assert.equal(await page.locator('#character-time').inputValue(), '0');
  assert.equal(await page.evaluate(() => document.body.dataset.equipmentReady), undefined);
  assert.equal(await page.locator('#attachment-test').isChecked(), false);
  assert.equal(await page.locator('#character-explode').inputValue(), '0'); assert.equal(await page.locator('#character-show-sockets').isChecked(), false);
  const restored = await page.evaluate(() => window.__voxkeraStudio().socketPosition);
  assert.ok(Math.hypot(...baseline.map((v, i) => v - restored[i])) < 1e-6, 'Rest pose restores authored head/socket position');
  await tool('model', 'model-transform'); await paint(); await page.screenshot({ path: path.join(output, 'workspace-owl.png') });
  // Clearing a pending mount must prevent a late response from recreating it.
  let release; const held = new Promise(resolve => { release = resolve; }); let requested;
  const started = new Promise(resolve => { requested = resolve; });
  await page.route('**/characters/rune-sword.json', async route => { requested(); await held; await route.continue(); });
  await tool('model', 'model-equipment'); await page.locator('#attachment-test').check(); await page.locator('#character-equip').click(); await started;
  await page.locator('#character-reset').click(); release(); await page.waitForLoadState('networkidle'); await paint();
  assert.equal(await page.evaluate(() => document.body.dataset.equipmentReady), undefined);
  await page.unroute('**/characters/rune-sword.json');
  // Main navigation has shortcuts, preserves the source and keeps only one tool visible.
  await page.locator('h1').click(); await page.keyboard.press('2');
  assert.equal(await page.locator('[data-open-tool="animate"]').getAttribute('aria-pressed'), 'true');
  assert.equal(await hash(), owlHash); await tool('animate', 'animate-key');
  await page.screenshot({ path: path.join(output, 'workspace-animation.png') });
  // Model fixture selection, clean rest and the two panels remain usable on a phone.
  await page.setViewportSize({ width: 390, height: 844 }); await page.locator('#workspace-close-tool').click();
  await page.screenshot({ path: path.join(output, 'workspace-mobile.png') });
  for (const selector of ['#recipe-import-action', '#character-export', '#character-reset', '#workspace-tools', '#character-time']) await inView(selector);
  await tool('model', 'model-shape'); await inView('[data-open-page="model-color"]'); await inView('#workspace-close-tool');
  await page.screenshot({ path: path.join(output, 'workspace-mobile-tools.png') });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
  await page.locator('#workspace-close-tool').click(); await page.locator('#workspace-library-toggle').click();
  await page.locator('#character-fixture').selectOption('black-gold-knight'); await page.waitForFunction(() => document.body.dataset.characterReady === 'black-gold-knight');
  assert.equal(await page.locator('#workspace-library-toggle').getAttribute('aria-expanded'), 'false');
  await page.setViewportSize({ width: 1600, height: 1000 }); await tool('model', 'model-transform'); await paint();
  const knight = JSON.parse(await page.locator('#character-json').inputValue()), rootPart = knight.parts.find(p => !p.parent);
  assert.equal(await page.locator('#character-part').inputValue(), rootPart.id);
  assert.equal(await page.locator('#edit-part-title').textContent(), rootPart.id);
  assert.equal(await page.locator('#edit-parent').inputValue(), '');
  await page.screenshot({ path: path.join(output, 'workspace-knight.png') });
  assert.notEqual(oldHash, owlHash); assert.deepEqual(errors, []);
  fs.writeFileSync(path.join(output, 'report.json'), JSON.stringify({ ok: true, date: '2026-11-05', palette: ['#800020', '#1C1C1C'], checks: ['primary controls fixed at desktop and mobile sizes', 'frequent tools require no scrolling at 1280x720', 'one active contextual tool', 'clean rest pose on import', 'unverified sword mounts require explicit placement-test opt-in', 'reset restores head/socket pose and removes sword without changing source', 'late attachment response cancelled by reset', 'tool shortcuts and mobile drawers'], owlSourceHash: owlHash, independentHumanReview: false }, null, 2) + '\n');
  console.log(`PASS Studio workspace: fixed tool access, clean rest/reset, explicit equipment, cancelled mount race, desktop/mobile journeys; ${output}`);
} catch (e) { if (page) await page.screenshot({ path: path.join(output, 'failure.png') }).catch(() => {}); throw e; }
finally { await browser?.close(); await new Promise(resolve => server.httpServer.close(resolve)); }
