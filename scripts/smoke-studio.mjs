import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { preview } from 'vite';
import { chromium } from 'playwright';
import { root } from './lib.mjs';
const output = path.join(root, 'artifacts/ai-native/e3-ui'); fs.mkdirSync(output, { recursive: true });
const server = await preview({ root: path.join(root, 'examples/character'), configFile: false, logLevel: 'silent', preview: { host: '127.0.0.1', port: 0, strictPort: true, open: false } });
let browser, page; const errors = [];
try {
  const chrome = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
  browser = await chromium.launch({ headless: true, executablePath: process.env.TOWER_CHROME || (process.platform === 'win32' && fs.existsSync(chrome) ? chrome : undefined), args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  page = await browser.newPage({ viewport: { width: 1600, height: 1000 } }); page.setDefaultTimeout(10000);
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/?review=neutral-v1&studio-test=1`, { waitUntil: 'networkidle' });
  const revision = () => page.evaluate(() => Number(document.body.dataset.characterRevision ?? 0));
  const changed = old => page.waitForFunction(old => Number(document.body.dataset.characterRevision) > old, old);
  const source = async () => JSON.parse(await page.locator('#character-json').inputValue());
  const hash = () => page.locator('#editor-source-hash').inputValue();
  await page.waitForFunction(() => document.body.dataset.characterReady === 'warden');
  const initial = await source(), head = initial.parts.find(part => part.id === 'head');
  await page.locator('#character-part').selectOption('head');
  await page.locator('#edit-pivot-x').fill(String(head.pivot[0] + 1));
  let old = await revision(); await page.locator('#edit-pivot-apply').click(); await changed(old);
  const edited = await source(); assert.equal(edited.parts.find(p => p.id === 'head').pivot[0], head.pivot[0] + 1);
  assert.deepEqual(edited.parts.filter(p => p.id !== 'head'), initial.parts.filter(p => p.id !== 'head'));
  assert.equal(await page.locator('#character-part').inputValue(), 'head');
  old = await revision(); await page.locator('#character-undo').click(); await changed(old); assert.deepEqual(await source(), initial);
  old = await revision(); await page.locator('#character-redo').click(); await changed(old); assert.deepEqual(await source(), edited);
  const download = async () => { const event = page.waitForEvent('download'); await page.locator('#character-export').click(); const d = await event; const bytes = fs.readFileSync(await d.path()); return bytes; };
  for (let round = 0; round < 10; round++) {
    const bytes = await download(); assert.deepEqual(JSON.parse(bytes.toString()), edited);
    old = await revision(); await page.locator('#character-import').setInputFiles({ name: 'roundtrip.json', mimeType: 'application/json', buffer: bytes }); await changed(old);
    assert.deepEqual(await source(), edited);
  }
  // Invalid source edits and stale agent patches preserve the last valid preview.
  const goodHash = await hash(), before = await revision();
  await page.locator('#edit-pivot-x').fill('999'); await page.locator('#edit-pivot-apply').click();
  await page.waitForFunction(() => document.querySelector('#editor-errors').textContent.includes('InvalidStructure'));
  assert.equal(await hash(), goodHash); assert.equal(await revision(), before);
  const patch = { baseHash: '0'.repeat(64), commands: [{ type: 'set-part-pivot', partId: 'head', value: [0, 0, 0] }] };
  await page.locator('#editor-patch').setInputFiles({ name: 'stale.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(patch)) });
  await page.waitForFunction(() => document.querySelector('#editor-errors').textContent.includes('SourceConflict'));
  assert.equal(await hash(), goodHash); assert.equal(await revision(), before);
  // Generated nonhumanoid: ellipsoid edits, moving socket and actual attachment.
  const owl = fs.readFileSync(path.join(root, 'examples/character/public/characters/copper-owl.json'));
  old = await revision(); await page.locator('#character-import').setInputFiles({ name: 'owl.json', mimeType: 'application/json', buffer: owl }); await changed(old);
  await page.locator('#character-part').selectOption('head');
  const owlBefore = await source(), shape = owlBefore.parts.find(p => p.id === 'head').shapes[0];
  assert.equal(shape.kind, 'ellipsoid');
  await page.locator('#edit-radius-x').fill(String(shape.radii[0] + 1));
  old = await revision(); await page.locator('#edit-shape-apply').click(); await changed(old);
  assert.equal((await source()).parts.find(p => p.id === 'head').shapes[0].radii[0], shape.radii[0] + 1);
  await page.locator('#character-socket').selectOption('head-top');
  await page.locator('#character-equip').click(); await page.waitForFunction(() => document.body.dataset.equipmentReady === 'rune-sword');
  const socket = (await source()).sockets.find(s => s.id === 'head-top');
  await page.locator('#edit-socket-y').fill(String(socket.position[1] + 1));
  old = await revision(); await page.locator('#edit-socket-apply').click(); await changed(old);
  await page.waitForFunction(() => document.body.dataset.equipmentReady === 'rune-sword');
  await page.locator('#character-clip').selectOption('scan');
  for (const time of [0, .5, 1]) {
    await page.locator('#character-time').evaluate((e, t) => { e.value = String(t); e.dispatchEvent(new Event('input', { bubbles: true })); }, time);
    const frame = await page.evaluate(() => window.__voxkeraDiagnostics().frames);
    await page.waitForFunction(n => window.__voxkeraDiagnostics().frames > n + 3, frame);
    const data = await page.evaluate(() => window.__voxkeraStudio());
    assert.ok(Math.hypot(...data.socketPosition.map((v, i) => v - data.attachmentAnchor[i])) < 1e-6, 'Attachment follows edited socket through motion');
  }
  const responsiveness = await page.evaluate(() => window.__voxkeraStudio().lastEditMs);
  await page.screenshot({ path: path.join(output, 'studio-desktop.png') });
  await page.setViewportSize({ width: 390, height: 844 }); await page.screenshot({ path: path.join(output, 'studio-mobile.png') });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'Mobile has no horizontal clipping');
  await page.evaluate(() => window.__voxkeraDispose()); assert.deepEqual(errors, []);
  fs.writeFileSync(path.join(output, 'report.json'), JSON.stringify({ ok: true, testedWorkspace: root, cases: ['warden pivot/history/10 roundtrips', 'invalid/stale atomic rejection', 'owl geometry/socket/motion attachment'], lastSocketEditMs: responsiveness, screenshots: ['studio-desktop.png', 'studio-mobile.png'] }, null, 2) + '\n');
  console.log('PASS Studio: source edits/history, ten round trips, invalid/stale rejection, generated geometry, moving socket attachment and responsive layout');
} catch (error) { if (page) await page.screenshot({ path: path.join(output, 'failure.png'), fullPage: true }).catch(() => {}); throw error; }
finally { await browser?.close(); await new Promise(resolve => server.httpServer.close(resolve)); }
