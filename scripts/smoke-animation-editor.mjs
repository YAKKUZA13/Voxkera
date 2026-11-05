import { studioLocator } from './studio-test-navigation.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { preview } from 'vite';
import { chromium } from 'playwright';
import { root } from './lib.mjs';
const output = path.join(root, 'artifacts/ai-native/animation-editor'); fs.mkdirSync(output, { recursive: true });
const server = await preview({ root: path.join(root, 'examples/character'), configFile: false, logLevel: 'silent', preview: { host: '127.0.0.1', port: 0, strictPort: true, open: false } });
let browser; const errors = [];
try {
  const chrome = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
  browser = await chromium.launch({ headless: true, executablePath: process.env.TOWER_CHROME || (process.platform === 'win32' && fs.existsSync(chrome) ? chrome : undefined), args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const control = selector => studioLocator(page, selector);
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } }); page.setDefaultTimeout(10000);
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/?review=neutral-v1&studio-test=1`, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => document.body.dataset.characterReady === 'warden');
  const revision = () => page.evaluate(() => Number(document.body.dataset.characterRevision));
  const changed = old => page.waitForFunction(old => Number(document.body.dataset.characterRevision) > old, old);
  const ready = () => page.waitForFunction(() => !document.querySelector('#animation-fields').disabled);
  const source = async () => JSON.parse(await control('#character-json').inputValue());
  const hash = () => control('#editor-source-hash').inputValue();
  const clickEdit = async id => { const old = await revision(); await control(`#animation-${id}`).click(); await changed(old); await ready(); };
  const history = async direction => { const old = await revision(); await control(`#character-${direction}`).click(); await changed(old); await ready(); };
  const frames = async () => { const f = await page.evaluate(() => window.__voxkeraDiagnostics().frames); await page.waitForFunction(f => window.__voxkeraDiagnostics().frames > f + 3, f); };
  const seek = async time => { await control('#character-time').evaluate((e, time) => { e.value = String(time); e.dispatchEvent(new Event('input', { bubbles: true })); }, time); await frames(); };
  const aligned = async () => {
    await page.waitForFunction(() => document.body.dataset.equipmentReady === 'rune-sword'); await frames();
    const data = await page.evaluate(() => window.__voxkeraStudio());
    const error = Math.hypot(...data.socketPosition.map((v, i) => v - data.attachmentAnchor[i])); assert.ok(error < 1e-6); return data.socketPosition;
  };
  let old = await revision(); await control('#character-import').setInputFiles(path.join(root, 'examples/character/public/characters/copper-owl.json')); await changed(old); await ready();
  await control('#character-play').uncheck(); await control('#character-clip').selectOption('');
  await control('#character-part').selectOption('head'); await control('#character-socket').selectOption('head-top');
  if(!await control('#attachment-test-label').evaluate(e=>e.hidden))await control('#attachment-test').check(); await control('#character-equip').click(); const rest = await aligned(), initial = await source();
  await page.locator('[data-open-tool=animate]').click();
  await control('#animation-new-id').fill('manual-review'); await clickEdit('add-clip');
  await page.waitForFunction(() => document.querySelector('#character-clip').value === 'manual-review');
  const newClipHash = await hash();
  await control('#animation-duration').fill('2'); await clickEdit('set-clip');
  await control('#animation-key-time').fill('2'); await control('#animation-rotation-y').fill('0.8'); await control('#animation-translation-x').fill('2'); await clickEdit('add-key');
  await control('#animation-key').selectOption('1'); await control('#animation-seek-key').click(); await frames();
  assert.equal(await control('#character-time').inputValue(), '2');
  const moved = await aligned(); assert.ok(Math.hypot(...moved.map((v, i) => v - rest[i])) > .01, 'Authored translation changes actual socket pose');
  await control('#animation-key-time').fill('1.75'); await clickEdit('set-key');
  await control('#animation-seek-key').click(); await frames(); assert.equal(await control('#character-time').inputValue(), '1.75');
  await control('#animation-interpolation').selectOption('step'); await clickEdit('set-track');
  await seek(.875); const stepped = await aligned(); assert.ok(Math.hypot(...stepped.map((v, i) => v - rest[i])) < 1e-6);
  await control('#animation-interpolation').selectOption('linear'); await clickEdit('set-track');
  const halfway = await aligned(); assert.ok(Math.hypot(...halfway.map((v, i) => v - rest[i])) > .01);
  const extraPart = initial.parts.find(p => p.id !== 'head').id;
  await control('#animation-part').selectOption(extraPart); await clickEdit('add-track');
  assert.equal(await control('#animation-track').inputValue(), extraPart);
  await clickEdit('remove-track'); assert.equal((await source()).clips.at(-1).tracks.length, 1);
  await control('#animation-event-id').fill('cue'); await control('#animation-event-time').fill('0.5'); await clickEdit('add-event');
  await control('#animation-event-id').fill('flash'); await control('#animation-event-time').fill('1.25'); await clickEdit('set-event');
  await control('#animation-event-time').fill('0.5'); await clickEdit('add-event');
  assert.deepEqual((await source()).clips.at(-1).events, [{ id: 'flash', time: .5 }, { id: 'flash', time: 1.25 }]);
  await seek(.4); await control('#character-play').check();
  await page.waitForFunction(() => document.querySelector('#character-events').textContent.includes('marker: flash'));
  await control('#character-play').uncheck();
  const eventsBefore = await control('#character-events').textContent();
  for (const t of [0, .5, 1.25, 1.75, 2]) { await seek(t); await aligned(); }
  assert.equal(await control('#character-events').textContent(), eventsBefore, 'Seek across authored events emits nothing');
  let validHash = await hash(); const validRevision = await revision();
  await control('#animation-duration').fill('0.2'); await control('#animation-set-clip').click();
  await page.waitForFunction(() => document.querySelector('#editor-errors').textContent.includes('InvalidKeyTime'));
  assert.equal(await hash(), validHash); assert.equal(await revision(), validRevision); assert.equal(await control('#character-time').inputValue(), '2');
  await control('#animation-key').selectOption('1'); await control('#animation-add-key').click();
  await page.waitForFunction(() => document.querySelector('#editor-errors').textContent.includes('InvalidKeyTime'));
  await ready(); assert.equal(await hash(), validHash);
  // One history step restores the entire event edit; redo restores canonical bytes.
  await history('undo'); assert.equal((await source()).clips.at(-1).events.length, 1);
  await history('redo'); assert.equal(await hash(), validHash);
  // The displacement above is a mechanical test. The reviewable example keeps its head centered.
  await control('#animation-key').selectOption('1'); await control('#animation-translation-x').fill('0');
  await control('#animation-rotation-y').fill('0.2'); await clickEdit('set-key'); validHash = await hash();
  const authored = await source(); fs.writeFileSync(path.join(output, 'copper-owl-animation.json'), await control('#character-json').inputValue());
  await control('#animation-track').selectOption('head'); await control('#animation-key').selectOption('1');
  await control('#animation-seek-key').click(); await frames(); await aligned();
  await control('#character-unequip').click();
  await page.locator('[data-open-tool=animate]').click();await page.locator('[data-open-page=animate-clip]').click();
  await page.screenshot({ path: path.join(output, 'studio-animation-overview.png') });
  await page.locator('[data-open-page=animate-key]').click();
  await page.screenshot({ path: path.join(output, 'studio-animation.png') });
  // Validated export/reimport x10 retains all animation source, without engine fields for the editor.
  for (let round = 0; round < 10; round++) {
    const event = page.waitForEvent('download'); await control('#character-export').click(); const download = await event;
    const bytes = fs.readFileSync(await download.path()); assert.deepEqual(JSON.parse(bytes.toString()), authored);
    old = await revision(); await control('#character-import').setInputFiles({ name: 'animation.json', mimeType: 'application/json', buffer: bytes }); await changed(old); await ready();
    assert.equal(await hash(), validHash);
  }
  await control('#character-play').uncheck(); await control('#character-clip').selectOption('manual-review');
  // Rename, remove event/key/clip, clamp after valid duration reduction; undo recovers source.
  await control('#animation-id').fill('renamed'); await clickEdit('set-clip');
  await page.waitForFunction(() => document.querySelector('#character-clip').value === 'renamed');
  await control('#animation-event').selectOption('1'); await clickEdit('remove-event'); await clickEdit('remove-event');
  await control('#animation-key').selectOption('1'); await control('#animation-key-time').fill('1'); await clickEdit('set-key');
  await seek(1.75); await control('#animation-duration').fill('1'); await clickEdit('set-clip');
  assert.equal(await control('#character-time').inputValue(), '1');
  await clickEdit('remove-key'); assert.equal((await source()).clips.at(-1).tracks[0].keys.length, 1);
  await clickEdit('remove-clip'); assert.equal(await control('#character-clip').inputValue(), ''); assert.equal(await control('#character-time').inputValue(), '0');
  await history('undo'); assert.equal((await source()).clips.at(-1).id, 'renamed');
  // The same commands are available to a source-hash-guarded agent patch.
  const baseHash = await hash(); old = await revision();
  await control('#editor-patch').setInputFiles({ name: 'animation-patch.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ baseHash, commands: [{ type: 'set-clip', clipId: 'renamed', id: 'renamed', duration: 1.5, loop: true }] })) });
  await changed(old); await ready(); assert.equal((await source()).clips.at(-1).loop, true);
  const agentHash = await hash(), agentRevision = await revision();
  await control('#editor-patch').setInputFiles({ name: 'stale-animation.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ baseHash, commands: [{ type: 'remove-clip', clipId: 'renamed' }] })) });
  await page.waitForFunction(() => document.querySelector('#editor-errors').textContent.includes('SourceConflict'));
  assert.equal(await hash(), agentHash); assert.equal(await revision(), agentRevision);
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true, 'Expanded animation editor fits mobile width');
  await control('#animation-key').scrollIntoViewIfNeeded(); await page.screenshot({ path: path.join(output, 'studio-animation-mobile.png') });
  assert.deepEqual(errors, []);
  fs.writeFileSync(path.join(output, 'report.json'), JSON.stringify({ ok: true, sourceHash: validHash, newClipHash, roundTrips: 10, actualSocketPoses: { rest, moved, stepped, halfway }, checks: ['clips/tracks/keys/events CRUD', 'linear/step actual pose', 'duplicate event IDs', 'playback emits authored marker', 'seek emits no events', 'equipment attachment <1e-6', 'atomic invalid duration and duplicate key', 'undo/redo', 'rename and remove clip', 'duration clamps preview', 'agent edit and stale rejection', 'expanded mobile layout'], visualApproval: 'not evaluated' }, null, 2) + '\n');
  console.log(`PASS animation editor browser: source CRUD, actual poses/socket alignment, seek, undo/redo, 10 round-trips and agent conflicts; ${output}`);
} finally { await browser?.close(); await new Promise(resolve => server.httpServer.close(resolve)); }
