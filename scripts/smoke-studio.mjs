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
  const initialStarted = performance.now();
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/?review=neutral-v1&studio-test=1`, { waitUntil: 'networkidle' });
  const revision = () => page.evaluate(() => Number(document.body.dataset.characterRevision ?? 0));
  const changed = old => page.waitForFunction(old => Number(document.body.dataset.characterRevision) > old, old);
  const source = async () => JSON.parse(await page.locator('#character-json').inputValue());
  const hash = () => page.locator('#editor-source-hash').inputValue();
  await page.waitForFunction(() => document.body.dataset.characterReady === 'warden');
  const initialPageReadyWallMs = performance.now() - initialStarted;
  const initial = await source(), head = initial.parts.find(part => part.id === 'head');
  await page.locator('#character-part').selectOption('head');
  await page.locator('#edit-pivot-x').fill(String(head.pivot[0] + 1));
  let old = await revision(); await page.locator('#edit-pivot-apply').click(); await changed(old);
  const edited = await source(); assert.equal(edited.parts.find(p => p.id === 'head').pivot[0], head.pivot[0] + 1);
  assert.deepEqual(edited.parts.filter(p => p.id !== 'head'), initial.parts.filter(p => p.id !== 'head'));
  assert.equal(await page.locator('#character-part').inputValue(), 'head');
  assert.equal(await page.locator('.source-change').count(), 1);
  await page.locator('.source-change').click();
  assert.deepEqual(JSON.parse(await page.locator('#source-before').textContent()), head);
  assert.deepEqual(JSON.parse(await page.locator('#source-after').textContent()), edited.parts.find(p => p.id === 'head'));
  await page.evaluate(() => document.querySelectorAll('aside').forEach(e => { e.scrollTop = 0; }));
  await page.screenshot({ path: path.join(output, 'studio-source-changes.png') });
  old = await revision(); await page.locator('#character-undo').click(); await changed(old); assert.deepEqual(await source(), initial);
  assert.equal(await page.locator('.source-change').count(), 0);
  old = await revision(); await page.locator('#character-redo').click(); await changed(old); assert.deepEqual(await source(), edited);
  const editedHash = await hash(); await page.locator('#source-pin-baseline').click();
  assert.equal(await page.locator('.source-change').count(), 0); assert.equal(await hash(), editedHash);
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
  const current = await source();
  const validPatch = { baseHash: goodHash, commands: [{ type: 'set-palette-color', paletteId: current.palette[0].id, value: [.2, .3, .4] }] };
  old = await revision(); await page.locator('#editor-patch').setInputFiles({ name: 'fresh.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(validPatch)) }); await changed(old);
  assert.deepEqual((await source()).palette[0].color, [.2, .3, .4]);
  assert.equal(await page.locator('.source-change').count(), 1); assert.match(await page.locator('.source-change').textContent(), /^palette/);
  old = await revision(); await page.locator('#character-undo').click(); await changed(old); assert.equal(await hash(), goodHash);
  const staleRevision = await revision();
  const patch = { baseHash: '0'.repeat(64), commands: [{ type: 'set-part-pivot', partId: 'head', value: [0, 0, 0] }] };
  await page.locator('#editor-patch').setInputFiles({ name: 'stale.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(patch)) });
  await page.waitForFunction(() => document.querySelector('#editor-errors').textContent.includes('SourceConflict'));
  assert.equal(await hash(), goodHash); assert.equal(await revision(), staleRevision);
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
  await page.locator('#character-play').uncheck(); await page.locator('#character-clip').selectOption('scan');
  await page.locator('#character-time').evaluate(e => { e.value = '0.5'; e.dispatchEvent(new Event('input', { bubbles: true })); });
  await page.locator('#character-equip').click(); await page.waitForFunction(() => document.body.dataset.equipmentReady === 'rune-sword');
  const socket = (await source()).sockets.find(s => s.id === 'head-top');
  await page.locator('#edit-socket-y').fill(String(socket.position[1] + 1));
  old = await revision(); await page.locator('#edit-socket-apply').click(); await changed(old);
  await page.waitForFunction(() => document.body.dataset.equipmentReady === 'rune-sword');
  assert.equal(await page.locator('#character-clip').inputValue(), 'scan'); assert.equal(await page.locator('#character-time').inputValue(), '0.5');
  const poseHash = await hash(), poseEvents = await page.locator('#character-events').textContent(), poses = [];
  for (const clip of (await source()).clips) {
    await page.locator('#character-clip').selectOption(clip.id);
    const times = [...new Set([...[0, .25, .5, .75, 1].map(fraction => fraction * clip.duration), ...clip.tracks.flatMap(track => track.keys.map(key => key.time))])].sort((a, b) => a - b);
    assert.ok(times.every(Number.isFinite), 'Every sampled authored time is finite');
    for (const time of times) {
      await page.locator('#character-time').evaluate((e, t) => { e.value = String(t); e.dispatchEvent(new Event('input', { bubbles: true })); }, time);
      const frame = await page.evaluate(() => window.__voxkeraDiagnostics().frames);
      await page.waitForFunction(n => window.__voxkeraDiagnostics().frames > n + 3, frame);
      const data = await page.evaluate(() => window.__voxkeraStudio());
      const error = Math.hypot(...data.socketPosition.map((v, i) => v - data.attachmentAnchor[i]));
      assert.ok(error < 1e-6, `${clip.id}@${time}: attachment follows edited socket`); poses.push({ clip: clip.id, time, anchorError: error });
    }
  }
  assert.equal(await hash(), poseHash); assert.equal(await page.locator('#character-events').textContent(), poseEvents, 'Timeline seeking emits no gameplay events');
  const responsiveness = await page.evaluate(() => window.__voxkeraStudio().lastEditMs);
  // Click a semantic diagnostic and select that exact value in the draft.
  const invalid = await source(); invalid.clips[0].tracks[0].part = 'missing';
  await page.locator('#character-json').fill(JSON.stringify(invalid, null, 2)); await page.locator('#character-build').click();
  await page.locator('#character-errors .issue-pointer').filter({ hasText: '/clips/0/tracks/0/part' }).click();
  assert.equal(await page.locator('#character-json').evaluate(e => e.value.slice(e.selectionStart, e.selectionEnd)), '"missing"');
  // Review the user's existing generated knight, with a local raster comparison.
  const knight = fs.readFileSync(path.join(root, 'skills/voxkera-assets/assets/black-gold-knight.json'));
  old = await revision(); await page.locator('#character-import').setInputFiles({ name: 'knight.json', mimeType: 'application/json', buffer: knight }); await changed(old);
  await page.locator('#character-play').uncheck(); await page.locator('#character-clip').selectOption('');
  await page.waitForFunction(() => window.__voxkeraDiagnostics().ready);
  const reference = await page.locator('canvas').screenshot(); const originalSource = await source(), originalHash = await hash();
  await page.locator('#review-reference').setInputFiles({ name: 'test-render-reference.png', mimeType: 'image/png', buffer: reference });
  await page.waitForFunction(() => !document.querySelector('.reference-overlay').hidden);
  assert.match(await page.locator('#review-reference-status').textContent(), /Projection is unaligned/);
  await page.locator('#review-opacity').fill('0.65');
  assert.equal(await page.locator('.reference-overlay').evaluate(e => e.style.opacity), '0.65');
  await page.locator('#review-scale').fill('1.2'); await page.locator('#review-offset-x').fill('10');
  assert.match(await page.locator('.reference-overlay').evaluate(e => e.style.transform), /translate\(10%, 0%\) scale\(1.2\)/);
  assert.equal(await page.locator('.reference-overlay').evaluate(e => getComputedStyle(e).objectFit), 'contain');
  for (const view of ['front', 'side', 'back', 'three-quarter']) {
    await page.locator('#character-view').selectOption(view);
    assert.equal(await page.locator('#character-view').inputValue(), view);
  }
  await page.screenshot({ path: path.join(output, 'studio-reference-overlay.png') });
  await page.locator('#review-reference-visible').uncheck();
  assert.deepEqual(await source(), originalSource); assert.equal(await hash(), originalHash);
  await page.locator('#review-reference-clear').click();
  assert.equal(await page.locator('.reference-overlay').getAttribute('src'), null);
  await page.locator('#review-reference').setInputFiles({ name: 'untrusted.svg', mimeType: 'image/svg+xml', buffer: Buffer.from('<svg/>') });
  await page.waitForFunction(() => document.querySelector('#review-reference-status').textContent.includes('Use a PNG'));
  await page.evaluate(() => document.querySelectorAll('aside').forEach(e => { e.scrollTop = 0; }));
  await page.screenshot({ path: path.join(output, 'studio-desktop.png') });
  await page.setViewportSize({ width: 390, height: 844 }); await page.screenshot({ path: path.join(output, 'studio-mobile.png') });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'Mobile has no horizontal clipping');
  await page.evaluate(() => window.__voxkeraDispose()); assert.deepEqual(errors, []);
  fs.writeFileSync(path.join(output, 'report.json'), JSON.stringify({ ok: true, testedWorkspace: root, cases: ['warden pivot/history/10 roundtrips', 'invalid/stale atomic rejection', 'ID-based change view/before-after/baseline pin/fresh agent patch', 'owl geometry/socket/all-key motion attachment/no seek events', 'clickable JSON Pointer issue', 'knight/raster reference/opacity/alignment/cameras/source isolation'], referenceImage: 'test render, not original user reference', initialPageReadyWallMs, initialTimingNote: 'Local navigation through networkidle and ready-source hook; includes networkidle wait, not pure compile/GPU time.', lastSocketEditMs: responsiveness, poses, screenshots: ['studio-desktop.png', 'studio-mobile.png', 'studio-reference-overlay.png', 'studio-source-changes.png'] }, null, 2) + '\n');
  console.log('PASS Studio: edits/history, ten round trips, invalid/stale rejection, moving attachments, issue navigation, local raster comparison, four cameras and responsive layout');
} catch (error) { if (page) await page.screenshot({ path: path.join(output, 'failure.png'), fullPage: true }).catch(() => {}); throw error; }
finally { await browser?.close(); await new Promise(resolve => server.httpServer.close(resolve)); }
