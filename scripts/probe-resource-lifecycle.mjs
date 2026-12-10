import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { chromium } from 'playwright';
import { preview } from 'vite';
import { createBrowserMemoryProbe } from './browser-memory.mjs';
import { root } from './lib.mjs';

const { values } = parseArgs({ options: {
  cycles: { type: 'string' }, channel: { type: 'string' }, software: { type: 'boolean' }, output: { type: 'string' },
  terrain: { type: 'boolean' }, 'gpu-memory': { type: 'boolean' },
} });
const cycles = Number(values.cycles ?? 1000);
assert.ok(Number.isSafeInteger(cycles) && cycles > 0);
const output = path.resolve(root, values.output ?? 'artifacts/v07-lifecycle/summary.json');
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const assetRoot = path.join(root, 'examples/asset-game');
const source = await readFile(path.join(assetRoot, 'public/assets/studio-owl.json'));
const original = { bytes: [...source], hash: sha(source) };
const edited = index => {
  const recipe = JSON.parse(source);
  recipe.palette[0].color[0] = .4 + index / 100;
  const shape = recipe.parts.find(part => part.shapes.some(shape => shape.kind === 'ellipsoid')).shapes.find(shape => shape.kind === 'ellipsoid');
  shape.radii[0] += 1;
  const bytes = Buffer.from(JSON.stringify(recipe));
  return { bytes: [...bytes], hash: sha(bytes) };
};
const variants = Array.from({ length: 10 }, (_, index) => edited(index));
const args = values.software ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : [];
const app = await preview({ root: assetRoot, configFile: false, logLevel: 'silent', preview: { host: '127.0.0.1', port: 0 } });
const origin = `http://127.0.0.1:${app.httpServer.address().port}`;
const urls = policy => `${origin}/?game-test=1&asset-cache=${policy}`;

function assertReleased(state) {
  for (const key of ['entries', 'leases', 'pending', 'inFlight', 'instances', 'geometryBytes', 'cpuComponents', 'idleBytes', 'retired',
    'meshes', 'geometries', 'materials', 'nodes']) assert.equal(state[key], 0, key);
}
async function state(page) {
  return page.evaluate(() => ({ ...window.__relay.state(), ...window.__relay.cache() }));
}
async function ready(page, hash = original.hash) {
  await page.waitForFunction(hash => {
    const state = window.__relay?.state();
    return state?.sourceHash === hash && state.ready;
  }, hash);
}
async function contextControl(page) {
  const before = await state(page);
  await page.evaluate(() => {
    const canvas = document.querySelector('#game');
    const gl = canvas.getContext('webgl2') ?? canvas.getContext('webgl');
    const extension = gl.getExtension('WEBGL_lose_context');
    if (!extension) throw new Error('WEBGL_lose_context is unavailable');
    window.__restoreRelay = () => extension.restoreContext();
    extension.loseContext();
  });
  await page.waitForFunction(() => window.__relay.cache().contextLost);
  await page.evaluate(({ bytes, hash }) => window.__relay.importBytes(bytes, hash), variants[0]);
  assert.equal((await state(page)).sourceHash, original.hash);
  await page.evaluate(() => window.__restoreRelay());
  await ready(page);
  const after = await state(page);
  assert.ok(after.frames > before.frames);
  for (const key of ['entries', 'leases', 'geometryBytes', 'instances', 'meshes', 'geometries']) assert.equal(after[key], before[key], key);
  const colors = await page.evaluate(async () => {
    const img = new Image();
    img.src = window.__relay.capture(64);
    await img.decode();
    const context = new OffscreenCanvas(64, 64).getContext('2d');
    context.drawImage(img, 0, 0);
    const { data } = context.getImageData(0, 0, 64, 64);
    const rgb = new Set();
    for (let index = 0; index < data.length; index += 4) rgb.add(data[index] * 65536 + data[index + 1] * 256 + data[index + 2]);
    return rgb.size;
  });
  assert.ok(colors > 12, 'Expected rendered geometry after context restore');
  return { restored: true, colors };
}

async function relayProbe(browser, policy) {
  const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const memory = await createBrowserMemoryProbe(browser, page, { gpuMemory: values['gpu-memory'] });
  try {
    await page.goto(urls(policy));
    await ready(page);
    const samples = [{ cycle: 0, state: await state(page), memory: await memory.snapshot() }];
    const checkpoints = [...new Set([Math.min(100, cycles), Math.min(500, cycles), cycles])];
    let completed = 0, elapsedMs = 0;
    for (const checkpoint of checkpoints) {
      elapsedMs += await page.evaluate(async ({ count, offset, original, variants }) => {
        const relay = window.__relay;
        const waitForRender = async () => {
          const deadline = performance.now() + 10_000;
          while (!relay.state().ready) {
            if (performance.now() > deadline) throw new Error('Relay did not reach a ready frame');
            await new Promise(resolve => requestAnimationFrame(resolve));
          }
        };
        const importAndRender = async asset => {
          await relay.importBytes(asset.bytes, asset.hash);
          await waitForRender();
          const state = relay.state(), cache = relay.cache();
          if (state.sourceHash !== asset.hash || !state.geometryShared || state.instances !== 3 ||
            cache.instances !== 6 || cache.leases !== 2 || cache.pending || cache.retired || cache.entries > 10) {
            throw new Error(`Invalid asset publication ${JSON.stringify({ state, cache })}`);
          }
        };
        const start = performance.now();
        for (let index = offset; index < offset + count; index++) {
          // A/B alternation with periodic unique assets exercises both reuse and eviction.
          const variant = index % 20 === 0 ? variants[1 + Math.floor(index / 20) % 9] : variants[0];
          await importAndRender(variant);
          await importAndRender(original);
          if (index % 25 === 0) {
            document.querySelector('#restart').click();
            await waitForRender();
            if (relay.cache().instances !== 6) throw new Error('Restart retained an old instance');
          }
        }
        return performance.now() - start;
      }, { count: checkpoint - completed, offset: completed, original, variants });
      completed = checkpoint;
      samples.push({ cycle: checkpoint, state: await state(page), memory: await memory.snapshot() });
      console.log(`Relay ${policy} ${checkpoint}/${cycles}`);
    }

    await page.evaluate(async ({ bytes }) => window.__relay.importBytes(bytes, '0'.repeat(64)), variants[0]);
    assert.match(await page.locator('#load-error').textContent(), /SHA-256 mismatch/);
    assert.equal((await state(page)).sourceHash, original.hash);
    await page.evaluate(async ({ earlier, later }) => {
      await Promise.all([
        window.__relay.importBytes(earlier.bytes, earlier.hash),
        window.__relay.importBytes(later.bytes, later.hash),
      ]);
    }, { earlier: variants[1], later: original });
    await ready(page);
    const context = await contextControl(page);
    // Isolate forced collection from the timed workload.
    await delay(800);
    const idle = await memory.snapshot();
    await memory.collectGarbage();
    await delay(350);
    const collected = await memory.snapshot();
    await page.evaluate(() => window.__relay.dispose());
    const released = await state(page);
    assertReleased(released);
    assert.deepEqual(errors, []);
    return { policy, elapsedMs, samples, context, idle, collected, released, disposed: await memory.snapshot() };
  } finally {
    await memory.close();
    await page.close();
  }
}

async function fetchControl(browser) {
  const page = await browser.newPage();
  try {
    await page.route('**/assets/studio-owl.json', route => route.fulfill({ status: 503, body: 'Injected fetch failure' }), { times: 1 });
    await page.goto(urls('active-only'));
    await page.waitForFunction(() => document.querySelector('#load-error').textContent.includes('HTTP 503'));
    assert.equal((await state(page)).entries, 0);
    await page.locator('#restart').click();
    await ready(page);
    assert.equal((await state(page)).instances, 6);
    await page.evaluate(() => window.__relay.dispose());
    assertReleased(await state(page));
    return { rejected: 503, recovered: true };
  } finally { await page.close(); }
}

async function workerProbe(page) {
  const cdp = await page.context().newCDPSession(page);
  const workers = new Set(), calls = new Map();
  let nextCall = 0;
  cdp.on('Target.attachedToTarget', ({ sessionId, targetInfo }) => {
    if (targetInfo.type === 'worker') workers.add(sessionId);
  });
  cdp.on('Target.detachedFromTarget', ({ sessionId }) => workers.delete(sessionId));
  cdp.on('Target.receivedMessageFromTarget', ({ message }) => {
    const reply = JSON.parse(message);
    calls.get(reply.id)?.(reply);
  });
  await cdp.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: false });
  return {
    async snapshot() {
      return Promise.all([...workers].map(async sessionId => {
        const id = ++nextCall;
        let timeout;
        try {
          const result = new Promise((resolve, reject) => {
            calls.set(id, ({ result, error }) => error ? reject(new Error(error.message)) : resolve(result));
            timeout = setTimeout(() => reject(new Error('Worker heap probe timed out')), 5000);
          });
          await cdp.send('Target.sendMessageToTarget', { sessionId, message: JSON.stringify({ id, method: 'Runtime.getHeapUsage' }) });
          return await result;
        } finally {
          clearTimeout(timeout);
          calls.delete(id);
        }
      }));
    },
    close() { return cdp.detach(); },
  };
}

async function terrainProbe(browser) {
  const server = await preview({ root: path.join(root, 'examples/terrain'), configFile: false, logLevel: 'silent',
    preview: { host: '127.0.0.1', port: 0 } });
  const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
  const workers = await workerProbe(page);
  const memory = await createBrowserMemoryProbe(browser, page, { gpuMemory: values['gpu-memory'] });
  const url = `http://127.0.0.1:${server.httpServer.address().port}/?terrain-benchmark=1&terrain-diagnostics=1&mesh-backend=transfer-scratch&mesh-workers=2`;
  const sample = async () => ({
    owned: await page.evaluate(() => ({
      ...window.__voxkeraTerrain.memoryState(), ...window.__voxkeraTerrain.cpuOwnership(),
      window: window.__voxkeraTerrain.admissionStatus(),
    })),
    workerHeaps: await workers.snapshot(),
    memory: await memory.snapshot(),
  });
  try {
    const policies = [];
    for (const cooldown of [0, 2]) {
      await page.goto(`${url}&visibility-cooldown=${cooldown}`);
      await page.waitForFunction(() => window.__voxkeraTerrain);
      const replay = await page.evaluate(async () => {
        const terrain = window.__voxkeraTerrain;
        await terrain.reset('mixed', 32, 417, 8);
        const teleport = await terrain.move('teleport', 4);
        const oscillation = await terrain.move('oscillate', 8);
        await terrain.brush(12);
        const { meshHashes, contentHash } = await terrain.inspect();
        return { visible: teleport.frames.map(frame => frame.visible), oscillation: oscillation.frames.map(frame => frame.visible),
          meshHashes, contentHash };
      });
      assert.notDeepEqual(replay.visible[0], replay.visible[1], 'Teleport must change visible chunks');
      const live = await sample();
      assert.equal(live.workerHeaps.length, 2);
      assert.ok(live.owned.window.scratchBytes > 0);
      assert.ok(live.owned.packetBytes > 0);
      assert.ok(live.owned.geometryBytes > 0);
      await page.evaluate(() => window.__voxkeraTerrain.closeWorkers());
      await delay(200);
      const stopped = await sample();
      assert.equal(stopped.workerHeaps.length, 0);
      for (const key of ['scratchBytes', 'workerHandlers', 'abortListeners']) assert.equal(stopped.owned.window[key], 0);
      await page.evaluate(() => window.__voxkeraTerrain.rebuild());
      const restarted = await sample();
      assert.equal(restarted.workerHeaps.length, 2);
      assert.equal(restarted.owned.window.workersStarted, live.owned.window.workersStarted + 2);
      assert.deepEqual(await page.evaluate(async () => (await window.__voxkeraTerrain.inspect()).meshHashes), replay.meshHashes);
      await page.evaluate(() => { window.__voxkeraTerrain.clear(); window.__voxkeraTerrain.closeWorkers(); });
      await delay(350);
      const idle = await sample();
      for (const key of ['meshes', 'geometries', 'geometryBytes', 'published', 'packetBytes', 'arrayComponents', 'activeIds', 'diagnosticRefs']) {
        assert.equal(idle.owned[key], 0, key);
      }
      await memory.collectGarbage();
      const collected = await sample();
      policies.push({ cooldown, replay, live, stopped, restarted, idle, collected });
    }
    assert.deepEqual(policies[1].replay, policies[0].replay);
    return policies;
  } finally {
    await workers.close();
    await memory.close();
    await page.close();
    await new Promise(resolve => server.httpServer.close(resolve));
  }
}

let browser;
try {
  browser = await chromium.launch({ channel: values.channel, headless: true, args });
  const devtools = await browser.newBrowserCDPSession();
  const { gpu } = await devtools.send('SystemInfo.getInfo');
  await devtools.detach();
  const fetch = values.terrain ? undefined : await fetchControl(browser);
  const policies = [];
  if (!values.terrain) {
    for (const policy of ['active-only', 'lru']) policies.push(await relayProbe(browser, policy));
  }
  const terrain = values.terrain ? await terrainProbe(browser) : undefined;
  await mkdir(path.dirname(output), { recursive: true });
  await writeFile(output, JSON.stringify({ cyclesPerPolicy: values.terrain ? undefined : cycles, browserVersion: browser.version(),
    renderer: gpu.auxAttributes?.glRenderer, args, fetch, policies: values.terrain ? undefined : policies, terrain }, null, 2) + '\n');
  console.log(`Resource lifecycle passed. Evidence ${output}`);
} finally {
  await browser?.close();
  await new Promise(resolve => app.httpServer.close(resolve));
}
