import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { createServer } from 'vite';

const root = fileURLToPath(new URL('../..', import.meta.url));
const out = resolve(root, 'artifacts/stage-ii-native');
const server = await createServer({ root, configFile: false, logLevel: 'error',
  server: { host: '127.0.0.1', port: 0, strictPort: true, hmr: false } });
await server.listen();
let browser;
try {
  browser = await chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : undefined,
    args: ['--enable-unsafe-webgpu', ...(process.platform === 'win32' ? ['--use-angle=d3d11'] : [])] });
  const url = `http://127.0.0.1:${server.httpServer.address().port}/research/h25/scene-renderer.html?audit`;
  const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(url);
  await page.waitForFunction(() => window.nativeScene, null, { timeout: 45_000 });
  const capabilities = await page.evaluate(() => window.nativeScene.capabilities());
  assert.equal(capabilities.backend, 'webgpu', await page.evaluate(() => window.nativeScene.reason()));
  assert.ok(capabilities.gpuAnimation && capabilities.gpuLod && capabilities.indirectDraws);
  const raster = [];
  for (const seconds of [0, .6, 1.2]) {
    const result = await page.evaluate(seconds => window.nativeScene.audit(seconds), seconds);
    assert.deepEqual(result.actual, result.expected);
    assert.equal(result.overflow, 0);
    assert.equal(result.drawCalls, 2);
    assert.ok(result.actual.every(rows => rows.length));
    raster.push(result);
  }
  assert.ok(new Set(raster.map(frame => frame.pixelHash)).size > 1, 'Expected visibly different GPU poses');
  const realtime = await page.evaluate(() => window.nativeScene.frame(2));
  assert.equal(realtime.dispatches, 3);
  assert.equal(realtime.readbackBytes, 0);
  await page.evaluate(() => window.nativeScene.simulateLoss());
  await page.waitForFunction(() => window.nativeScene.capabilities().backend === 'webgl2');
  const recovery = await page.evaluate(async () => {
    let frame;
    for (let i = 0; i < 30 && !frame?.drawCalls; i++) {
      await new Promise(resolve => requestAnimationFrame(resolve));
      frame = await window.nativeScene.frame(2);
    }
    return { frame, reason: window.nativeScene.reason() };
  });
  assert.ok(recovery.frame.drawCalls > 0 && recovery.reason);
  await page.evaluate(() => window.nativeScene.dispose());
  await assert.rejects(page.evaluate(() => window.nativeScene.frame(2)), /disposed/);
  assert.deepEqual(errors, []);
  await page.close();
  const unavailable = await browser.newPage();
  await unavailable.addInitScript(() => Object.defineProperty(navigator, 'gpu', { value: undefined }));
  await unavailable.goto(url);
  await unavailable.waitForFunction(() => window.nativeScene);
  assert.equal(await unavailable.evaluate(() => window.nativeScene.capabilities().backend), 'webgl2');
  await unavailable.evaluate(() => window.nativeScene.dispose());
  const integrated = await browser.newPage({ viewport: { width: 960, height: 540 } });
  integrated.on('pageerror', error => errors.push(error.message));
  await integrated.goto(url + '&rig&terrain');
  await integrated.waitForFunction(() => window.nativeScene);
  const nativeRig = await integrated.evaluate(async () => {
    const scene = window.nativeScene;
    const first = await scene.audit(.6);
    const before = await scene.audit(.6);
    const accepted = scene.editTerrain(2);
    const stale = scene.editTerrain(1);
    const after = await scene.audit(.6);
    const realtime = await scene.frame(.7);
    const capabilities = scene.capabilities();
    scene.simulateLoss();
    return { first, before, accepted, stale, after, realtime, capabilities };
  });
  assert.equal(nativeRig.capabilities.backend, 'webgpu');
  assert.ok(nativeRig.capabilities.gpuTerrain);
  for (const frame of [nativeRig.first, nativeRig.before, nativeRig.after]) {
    assert.deepEqual(frame.actual, frame.expected);
    assert.ok(frame.matrixError < .00004, JSON.stringify(frame));
    assert.equal(frame.terrainDraws, 1);
  }
  assert.equal(nativeRig.accepted, 1);
  assert.equal(nativeRig.stale, 0);
  assert.equal(nativeRig.first.dispatches, 7);
  assert.equal(nativeRig.before.dispatches, 3);
  assert.equal(nativeRig.after.dispatches, 7);
  assert.notEqual(nativeRig.before.pixelHash, nativeRig.after.pixelHash);
  assert.equal(nativeRig.realtime.readbackBytes, 0);
  await integrated.waitForFunction(() => window.nativeScene.capabilities().backend === 'webgl2');
  await integrated.evaluate(() => window.nativeScene.dispose());
  const formats = [];
  for (const flags of ['&half-fixture&full-geometry', '&half-fixture']) {
    const formatPage = await browser.newPage({ viewport: { width: 960, height: 540 } });
    formatPage.on('pageerror', error => errors.push(error.message));
    await formatPage.goto(url + flags);
    await formatPage.waitForFunction(() => window.nativeScene);
    formats.push(await formatPage.evaluate(async () => {
      const { pixelHash, actual } = await window.nativeScene.audit(.6);
      const bytes = window.nativeScene.geometryBytes();
      window.nativeScene.dispose();
      return { bytes, pixelHash, actual };
    }));
    await formatPage.close();
  }
  const [full, packed] = formats;
  assert.equal(packed.pixelHash, full.pixelHash);
  assert.deepEqual(packed.actual, full.actual);
  assert.equal(packed.bytes.vertices * 3, full.bytes.vertices * 2);
  assert.ok(packed.bytes.indices <= full.bytes.indices * .51);
  assert.deepEqual(errors, []);
  await mkdir(out, { recursive: true });
  await writeFile(resolve(out, 'renderer.json'), JSON.stringify({ browser: browser.version(), capabilities,
    raster, realtime, recovery, nativeRig, formats }, null, 2));
  console.log('PASS native renderer: motion and LOD visibility parity, resident indirect draws, no frame readback, device loss and fallback');
} finally {
  await browser?.close();
  await server.close();
}
