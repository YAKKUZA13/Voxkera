import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { cpus, release, totalmem } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { chromium } from 'playwright';
import { preview } from 'vite';
import { createApp } from '../apps/server/src/app.ts';

const { values } = parseArgs({ options: {
  output: { type: 'string' }, label: { type: 'string' },
  video: { type: 'boolean' }, 'canvas-video': { type: 'boolean' },
  blocks: { type: 'string', default: '1' },
  dungeon: { type: 'string', default: 'hollow-vestibule' },
  seconds: { type: 'string', default: '30' },
  assets: { type: 'string' },
} });
const out = resolve(values.output ?? 'artifacts/wave-d');
const label = values.label ?? 'game';
const blocks = Number(values.blocks);
const duration = Number(values.seconds) * 1000;
const viewport = { width: 1280, height: 720 };
mkdirSync(out, { recursive: true });
const lock = readFileSync('package-lock.json');
const nonEnginePackages = Object.entries(JSON.parse(lock).packages)
  .filter(([name]) => name.startsWith('node_modules/') && !name.includes('@voxkera/'))
  .map(([name, entry]) => [name, entry.version ?? null, entry.integrity ?? null])
  .sort(([a], [b]) => a.localeCompare(b));

function installProbe({ video, canvasVideo, label }) {
  const state = { frames: [], input: [], capture: false, first: null, latest: null, longTasks: [], assets: [] };
  window.__waveD = state;
  window.__waveDAsset = (id, started, finished, ok) => {
    state.assets.push({ id, started, finished, ok });
  };
  window.__waveDNeedsFirst = true;
  if (PerformanceObserver.supportedEntryTypes.includes('longtask')) {
    new PerformanceObserver(list => {
      state.longTasks.push(...list.getEntries().map(entry => [entry.startTime, entry.duration]));
    }).observe({ type: 'longtask', buffered: true });
  }
  window.addEventListener('keydown', event => {
    if (state.capture && event.isTrusted && !event.repeat) {
      state.input.push({ code: event.code, at: event.timeStamp, handler: performance.now(), before: state.latest });
    }
  }, true);
  let hud;
  let nextHud = 0;
  if (video) {
    window.addEventListener('DOMContentLoaded', () => {
      hud = document.createElement('output');
      Object.assign(hud.style, {
        position: 'fixed', top: '12px', left: '12px', zIndex: '2147483647',
        background: '#10151ceb', color: '#ffffff', padding: '9px 13px',
        font: 'bold 15px monospace', whiteSpace: 'pre', pointerEvents: 'none',
      });
      hud.textContent = label + ' | Loading';
      document.body.append(hud);
      if (canvasVideo) {
        const recording = document.createElement('canvas');
        recording.width = innerWidth;
        recording.height = innerHeight;
        const drawing = recording.getContext('2d');
        const mimeType = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm']
          .find(type => MediaRecorder.isTypeSupported(type));
        const recorder = new MediaRecorder(recording.captureStream(30), { mimeType, videoBitsPerSecond: 4_000_000 });
        const chunks = [];
        recorder.addEventListener('dataavailable', event => { if (event.data.size) chunks.push(event.data); });
        const timer = setInterval(() => {
          drawing.fillStyle = '#131922';
          drawing.fillRect(0, 0, recording.width, recording.height);
          const game = document.querySelector('canvas');
          if (game && state.first) drawing.drawImage(game, 0, 0, recording.width, recording.height);
          const lines = hud.textContent.split('\n');
          drawing.fillStyle = '#10151ceb';
          drawing.fillRect(12, 12, 715, 18 + 22 * lines.length);
          drawing.font = 'bold 16px monospace';
          drawing.fillStyle = 'white';
          lines.forEach((line, i) => drawing.fillText(line, 24, 35 + 22 * i));
        }, 1000 / 30);
        window.__waveDFinishRecording = () => new Promise(resolve => {
          recorder.addEventListener('stop', () => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result);
            reader.readAsDataURL(new Blob(chunks, { type: mimeType }));
          }, { once: true });
          clearInterval(timer);
          recorder.stop();
          recorder.stream.getTracks().forEach(track => track.stop());
        });
        recorder.start();
      }
    }, { once: true });
  }
  window.__waveDFrame = (snapshot, simMs, sceneReady, activeMeshes) => {
    const now = performance.now();
    const player = snapshot?.entities.find(entity => entity.kind === 'player');
    if (!player) return;
    state.latest = {
      tick: snapshot.tick, x: player.pose.position.x, z: player.pose.position.z,
      mobs: snapshot.entities.filter(entity => entity.kind === 'mob' || entity.kind === 'boss').length,
      hp: player.hp, outcome: snapshot.outcome ?? null,
      action: player.action?.instanceId ?? null,
    };
    if (sceneReady && activeMeshes > 0) {
      state.first ??= now;
      window.__waveDNeedsFirst = false;
    }
    if (state.capture) {
      state.frames.push([now, simMs, activeMeshes, state.latest]);
      for (let i = state.input.length - 1; i >= 0; i--) {
        const event = state.input[i];
        if (now - event.at > 500) break;
        if (event.frame === undefined) event.frame = now;
        if (event.action === undefined && state.latest.action &&
            state.latest.action !== event.before?.action) event.action = now;
        if (event.moved === undefined && event.before &&
            Math.hypot(state.latest.x - event.before.x, state.latest.z - event.before.z) > 0.015) {
          event.moved = now;
        }
      }
    }
    if (hud && now >= nextHud) {
      nextHud = now + 250;
      const recent = state.frames.slice(-30);
      const span = recent.at(-1)?.[0] - recent[0]?.[0];
      const gaps = recent.slice(1).map((frame, i) => frame[0] - recent[i][0]).sort((a, b) => a - b);
      const p95 = gaps[Math.ceil(gaps.length * .95) - 1];
      const move = state.input.find(event => event.code === 'KeyD');
      hud.textContent = label + ' | First game frame ' + (state.first?.toFixed(0) ?? '…') + ' ms\n' +
        (span > 0 ? (1000 * (recent.length - 1) / span).toFixed(1) : '…') +
        ' FPS | Frame p95 ' + (p95?.toFixed(1) ?? '…') + ' ms' +
        ' | Move ' + (move?.moved ? (move.moved - move.at).toFixed(1) : '…') + ' ms\n' +
        'Tick ' + state.latest.tick + ' | Enemies ' + state.latest.mobs;
    }
  };
}

function distribution(values) {
  const sorted = values.slice().sort((a, b) => a - b);
  const at = p => sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)] ?? null;
  return { count: values.length, p50: at(.5), p95: at(.95), p99: at(.99), max: sorted.at(-1) ?? null };
}

async function trial(browser, url, block) {
  const context = await browser.newContext({
    viewport, deviceScaleFactor: 1,
    ...(values.video && !values['canvas-video'] ? { recordVideo: { dir: out, size: viewport } } : {}),
  });
  const errors = [];
  try {
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    await cdp.send('Performance.enable');
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(installProbe, { video: Boolean(values.video), canvasVideo: Boolean(values['canvas-video']), label });
    const search = new URLSearchParams({ mode: 'sandbox', class: 'witch' });
    if (values.assets) search.set('asset-policy', values.assets);
    await page.goto(`${url}/#/play/${values.dungeon}?${search}`);
    await page.waitForFunction(() => window.__waveD?.first !== null && window.__waveD?.latest?.tick >= 10,
      undefined, { timeout: 60000 });
    await page.locator('canvas').first().waitFor({ state: 'visible' });
    const initial = await page.evaluate(() => {
      window.__waveD.capture = true;
      return window.__waveD.latest;
    });
    await page.mouse.move(890, 359);
    const start = Date.now();
    await page.keyboard.down('KeyD');
    try {
      await page.waitForFunction(x => window.__waveD.latest.x >= x + 7, initial.x, { timeout: 12000 });
    } finally { await page.keyboard.up('KeyD'); }
    await page.waitForFunction(() => window.__waveD.latest.mobs > 0, undefined, { timeout: 12000 });
    await page.mouse.down();
    try {
      while (Date.now() - start < duration) {
        await page.keyboard.press('Digit1');
        await page.waitForTimeout(500);
        await page.keyboard.press('Space');
        await page.waitForTimeout(700);
        await page.keyboard.press('KeyH');
        await page.waitForTimeout(800);
      }
    } finally { await page.mouse.up(); }
    const { metrics: cdpMetrics } = await cdp.send('Performance.getMetrics');
    const result = await page.evaluate(() => {
      window.__waveD.capture = false;
      const canvas = document.querySelector('canvas');
      const gl = canvas.getContext('webgl2') ?? canvas.getContext('webgl');
      const debug = gl?.getExtension('WEBGL_debug_renderer_info');
      return {
        ...window.__waveD,
        gpu: debug ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) : null,
        canvas: [canvas.width, canvas.height], isolated: crossOriginIsolated,
      };
    });
    assert.deepEqual(errors, []);
    assert.ok(result.frames.length > 30 && result.frames.some(frame => frame[3].mobs > 0));
    const intervals = result.frames.slice(1).map((frame, i) => frame[0] - result.frames[i][0]);
    const combatIntervals = intervals.filter((_, i) => result.frames[i][3].mobs > 0 && !result.frames[i][3].outcome);
    const firstEnemyFrame = result.frames.findIndex(frame => frame[3].mobs > 0);
    const metrics = {
      firstGameFrameMs: result.first, fps: 1000 * intervals.length / intervals.reduce((a, b) => a + b, 0),
      frameMs: distribution(intervals), combatFrameMs: distribution(combatIntervals),
      firstEnemyFrameGapMs: firstEnemyFrame > 0 ? intervals[firstEnemyFrame - 1] : null,
      over16_67: intervals.filter(ms => ms > 1000 / 60).length,
      over33_33: intervals.filter(ms => ms > 1000 / 30).length,
      handlerMs: distribution(result.input.map(event => event.handler - event.at)),
      inputToNextGameFrameMs: distribution(result.input.filter(event => event.frame !== undefined).map(event => event.frame - event.at)),
      movementToGameFrameMs: result.input.find(event => event.code === 'KeyD')?.moved -
        result.input.find(event => event.code === 'KeyD')?.at,
      simStepMs: distribution(result.frames.map(frame => frame[1])),
      activeMeshes: distribution(result.frames.map(frame => frame[2])),
      assetPreparation: result.assets.length ? {
        templates: result.assets.length,
        beforeFirst: result.assets.filter(asset => asset.finished < result.first).length,
        afterFirstMaxMs: Math.max(0, ...result.assets.filter(asset => asset.finished > result.first).map(asset => asset.finished - asset.started)),
        totalMs: result.assets.reduce((sum, asset) => sum + asset.finished - asset.started, 0),
        failed: result.assets.filter(asset => !asset.ok).length,
      } : null,
      finalJsHeapBytes: cdpMetrics.find(metric => metric.name === 'JSHeapUsedSize')?.value,
    };
    const video = page.video();
    if (values['canvas-video']) {
      const data = await page.evaluate(() => window.__waveDFinishRecording());
      assert.match(data, /^data:video\/webm/);
      const bytes = Buffer.from(data.slice(data.indexOf(',') + 1), 'base64');
      assert.ok(bytes.length > 10_000 && bytes.readUInt32BE(0) === 0x1a45dfa3);
      writeFileSync(join(out, `${label}.webm`), bytes);
    }
    await context.close();
    if (video) {
      await video.saveAs(join(out, `${label}.webm`));
      await video.delete();
    }
    return { block, label, initial, metrics, ...result };
  } finally { await context.close(); }
}

const app = createApp({ storePath: join(mkdtempSync(join(out, 'db-')), 'db.json') });
let browser, server;
try {
  const port = await app.listen(0);
  server = await preview({
    configFile: resolve('apps/web/vite.config.ts'), root: resolve('apps/web'),
    preview: { host: '127.0.0.1', port: 0, proxy: { '/api': { target: `http://127.0.0.1:${port}` } } }, logLevel: 'warn',
  });
  const address = server.httpServer.address();
  assert.ok(address && typeof address !== 'string');
  browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--use-angle=d3d11'] });
  const blockOffset = process.env.WAVE_D_BLOCK_OFFSET === undefined ? 0 : Number(process.env.WAVE_D_BLOCK_OFFSET);
  writeFileSync(join(out, `${label}-environment.json`), JSON.stringify({
    label, os: release(), cpu: cpus()[0]?.model, ram: totalmem(), browser: browser.version(), viewport,
    node: process.version, lock: createHash('sha256').update(lock).digest('hex'),
    nonEngineLock: createHash('sha256').update(JSON.stringify(nonEnginePackages)).digest('hex'),
    engine: JSON.parse(readFileSync('vendor/voxkera/manifest.json')).packages.map(({ name, version, sha256 }) =>
      ({ name, version, sha256 })),
    dungeon: values.dungeon, seed: 42, duration, video: Boolean(values.video), assetPolicy: values.assets ?? 'original',
  }, null, 2));
  for (let block = 0; block < blocks; block++) {
    const result = await trial(browser, `http://127.0.0.1:${address.port}`, block + blockOffset);
    appendFileSync(join(out, `${label}-trials.ndjson`), JSON.stringify(result) + '\n');
    console.log(JSON.stringify({ label, block: result.block, gpu: result.gpu, ...result.metrics }));
  }
} finally {
  await browser?.close();
  if (server) await new Promise(resolve => server.httpServer.close(resolve));
  await app.close();
}
