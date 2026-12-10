import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { cpus, release } from 'node:os';
import { resolve, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { chromium } from 'playwright';
import { build, preview } from 'vite';

const { values } = parseArgs({ options: {
  blocks: { type: 'string', default: '7' },
  output: { type: 'string', default: 'research/h33/results' },
  smoke: { type: 'boolean' },
} });
const out = resolve(values.output);
mkdirSync(out, { recursive: true });
const root = resolve('research/h33');
const dist = resolve('artifacts/h33/dist');
const owl = readFileSync('examples/asset-game/public/assets/studio-owl.json', 'utf8');
const routes = {
  pass: [0, 1, 2, 3, 4, 5],
  return: [2, 3, 4, 3, 2, 1],
  boundary: [6, 7, 6, 7, 6, 7],
  teleport: [0, 1, 2, 11, 10, 9],
};
const controls = ['actual', 'eager', 'lazy', 'ring', 'predictive'];
const network = values.smoke ? [60] : [0, 60, 150];
const blocks = values.smoke ? 1 : Number(values.blocks);
const traceFile = join(out, 'trials.ndjson');
const digest = value => createHash('sha256').update(value).digest('hex');
const viewport = { width: 960, height: 540 };
const variants = new Map(), responses = new Map();
for (const diversity of ['shared', 'unique']) {
  variants.set(diversity, Array.from({ length: 12 }, (_, index) => {
    const identity = diversity === 'shared' ? index % 3 : index;
    const recipe = JSON.parse(owl);
    recipe.id = `owl-${identity}`;
    recipe.palette[0].color[0] = .2 + identity / 25;
    const bytes = Buffer.from(JSON.stringify(recipe));
    const hash = digest(bytes);
    responses.set(hash, bytes);
    return { id: `zone-${index}`, index, x: index * 36, z: (index % 2) * 8, radius: 5, hash, bytes: bytes.length };
  }));
}

await build({ root, configFile: false, logLevel: 'warn', build: { outDir: dist, emptyOutDir: true } });
const server = await preview({
  root, configFile: false, logLevel: 'warn', build: { outDir: dist },
  preview: { host: '127.0.0.1', port: 0 },
  plugins: [{
    name: 'h33-controlled-origin',
    configurePreviewServer(server) {
      server.middlewares.use((request, response, next) => {
        const path = request.url?.match(/^\/assets\/(0|60|150)\/([a-f0-9]{64})$/);
        const bytes = path && responses.get(path[2]);
        if (!bytes) return next();
        const latency = Number(path[1]);
        const chunkSize = 2048;
        const interval = 8;
        void (async () => {
          await delay(latency);
          if (response.destroyed) return;
          response.writeHead(200, {
            'Content-Type': 'application/json', 'Content-Length': bytes.length, 'Cache-Control': 'no-store',
          });
          for (let offset = 0; offset < bytes.length; offset += chunkSize) {
            if (response.destroyed) return;
            response.write(bytes.subarray(offset, offset + chunkSize));
            if (offset + chunkSize < bytes.length) await delay(interval);
          }
          response.end();
        })().catch(error => response.destroy(error));
      });
    },
  }],
});
const address = server.httpServer.address();
assert.ok(address && typeof address !== 'string');
const url = `http://127.0.0.1:${address.port}`;
const p = (values, q) => values.slice().sort((a, b) => a - b)[Math.ceil(values.length * q) - 1];
const browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--use-angle=d3d11'] });

async function trial(page, settings, route) {
  await page.evaluate(settings => window.__h33.start(settings), settings);
  let observed;
  try {
    for (const [step, index] of route.entries()) {
      await page.keyboard.press(`Key${String.fromCharCode(65 + index)}`);
      await page.waitForFunction(step => {
        const state = window.__h33.state();
        return state.failure || state.transitions[step]?.ready;
      }, step, { timeout: 10000 });
      const state = await page.evaluate(() => window.__h33.state().failure);
      assert.ok(!state, state);
      if (step < route.length - 1) await page.waitForTimeout(100);
    }
    observed = await page.evaluate(() => window.__h33.state());
  } finally {
    const final = await page.evaluate(() => window.__h33.close());
    assert.ok(['entries', 'leases', 'instances', 'geometryBytes', 'idleBytes', 'pending'].every(key => final[key] === 0),
      JSON.stringify(final));
  }
  const demanded = new Set(route.map(index => settings.zones[index].id));
  const latencies = observed.transitions.map((item, index) => {
    const zone = settings.zones[route[index]];
    assert.equal(item.hash, zone.hash);
    assert.equal(item.readyActors, settings.actorsPerZone);
    assert.ok(item.ready >= item.published && item.published >= item.start && item.start >= item.input);
    return item.ready - item.input;
  });
  assert.ok(observed.peakPending <= 3);
  const bytes = observed.requests.reduce((sum, item) => sum + item.bytes, 0);
  const wasted = observed.requests.filter(item => item.priority === 'speculative' && !demanded.has(item.zone))
    .reduce((sum, item) => sum + item.bytes, 0);
  return { ...observed, metrics: { first: latencies[0], zoneReadyP95: p(latencies.slice(1), .95),
    last: latencies.at(-1), latencies, bytes, wasted, frameP95: p(observed.frames, .95),
    frameP99: p(observed.frames, .99), peakGeometry: observed.peakGeometry } };
}

try {
  const page = await browser.newPage({ viewport, deviceScaleFactor: 1 });
  await page.goto(url);
  const gpu = await page.locator('canvas').evaluate(canvas => {
    const gl = canvas.getContext('webgl2');
    const debug = gl.getExtension('WEBGL_debug_renderer_info');
    return debug && gl.getParameter(debug.UNMASKED_RENDERER_WEBGL);
  });
  writeFileSync(join(out, 'environment.json'), JSON.stringify({ browser: browser.version(), os: release(),
    cpu: cpus()[0]?.model, gpu, viewport, blocks, network, routes, controls, source: digest(owl),
    requestChunkBytes: 2048, requestChunkIntervalMs: 8, fixtures: Object.fromEntries(variants) }, null, 2));
  for (let block = 0; block < blocks; block++) {
    for (const latency of network) {
      for (const [name, route] of Object.entries(routes)) {
        for (let offset = 0; offset < controls.length; offset++) {
          const policy = controls[(offset + block) % controls.length];
          const diversity = block % 2 ? 'shared' : 'unique';
          const actorsPerZone = block % 2 ? 16 : 48;
          const state = await trial(page, { policy, fixture: latency, zones: variants.get(diversity), actorsPerZone }, route);
          appendFileSync(traceFile, JSON.stringify({ block, latency, name, policy, diversity, actorsPerZone, ...state }) + '\n');
        }
      }
    }
    console.log(`H33 block ${block + 1}/${blocks}`);
  }
  const zones = variants.get('unique');
  await page.evaluate(zones => window.__h33.start({ policy: 'predictive', fixture: 150, zones, actorsPerZone: 16 }), zones);
  await page.keyboard.press('KeyA');
  await page.waitForFunction(() => window.__h33.state().requests.length === 1);
  await page.keyboard.press('KeyL');
  await page.waitForFunction(() => window.__h33.state().transitions.some(item => item.zone === 'zone-11' && item.ready));
  const supersession = await page.evaluate(() => window.__h33.state());
  assert.ok(supersession.requests.find(row => row.zone === 'zone-0')?.cancelled);
  assert.ok(supersession.transitions.filter(row => row.zone === 'zone-0').every(row => !row.published));
  const afterSupersession = await page.evaluate(() => window.__h33.close());
  assert.equal(afterSupersession.geometryBytes, 0);

  const corrupted = zones[0];
  await page.route(`**/assets/0/${corrupted.hash}`, route => route.fulfill({
    contentType: 'application/json', body: 'x'.repeat(corrupted.bytes),
  }));
  await page.evaluate(zones => window.__h33.start({ policy: 'lazy', fixture: 0, zones, actorsPerZone: 16 }), zones);
  await page.keyboard.press('KeyA');
  await page.waitForFunction(() => window.__h33.state().failure);
  const integrity = await page.evaluate(() => window.__h33.state());
  assert.match(integrity.failure, /SHA-256 mismatch/);
  assert.equal(integrity.transitions[0].published, undefined);
  const afterIntegrity = await page.evaluate(() => window.__h33.close());
  assert.equal(afterIntegrity.geometryBytes, 0);
  writeFileSync(join(out, 'correctness.json'), JSON.stringify({ supersession, afterSupersession, integrity, afterIntegrity }, null, 2));
  const trials = readFileSync(traceFile, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  const summary = Object.fromEntries(network.map(latency => [latency, Object.fromEntries(Object.keys(routes).map(name =>
    [name, Object.fromEntries(controls.map(policy => {
      const rows = trials.filter(row => row.latency === latency && row.name === name && row.policy === policy);
      return [policy, Object.fromEntries(['first', 'zoneReadyP95', 'last', 'bytes', 'wasted', 'frameP95',
        'frameP99', 'peakGeometry'].map(metric => [metric, p(rows.map(row => row.metrics[metric]), .5)]))];
    }))]))]));
  writeFileSync(join(out, 'summary.json'), JSON.stringify(summary, null, 2));
} finally {
  await browser.close();
  await new Promise(resolve => server.httpServer.close(resolve));
}
