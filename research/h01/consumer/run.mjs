import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { cpus, release, totalmem } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { chromium } from 'playwright';
import { example, repo, serve } from './instrument.mjs';

const here = fileURLToPath(new URL('.', import.meta.url));
const tag = process.argv.find(arg => arg.startsWith('--tag='))?.slice(6);
assert.match(tag ?? '', /^[a-z0-9-]+$/u, 'Provide a unique --tag');
const smoke = process.argv.includes('--smoke');
const captureOnly = process.argv.includes('--capture');
const renderer = process.argv.find(arg => arg.startsWith('--renderer='))?.slice(11) ?? 'hardware';
assert.ok(['hardware', 'swiftshader'].includes(renderer), 'Invalid --renderer');
const destination = join(here, 'artifacts', tag);
await mkdir(join(here, 'artifacts'), { recursive: true });
await mkdir(destination);
const { buffers, hashes } = await assets();
const modes = ['A', 'C', 'D', 'F'];
const repeats = smoke ? 1 : 3;
const requests = smoke ? 3 : 200;
const transportRequests = smoke ? 3 : 120;
const transportRepeats = smoke ? 1 : 3;
const count = 4;
const memoryMax = 2 * 1024 ** 3;
const memoryIntervalMs = 100;
const viewport = { width: 640, height: 400 };
const orders = [['A', 'C', 'D', 'F'], ['F', 'D', 'C', 'A'], ['D', 'A', 'F', 'C']];
const record = (name, data) => appendFile(join(destination, name), `${JSON.stringify(data)}\n`);
const server = await serve(destination);
const url = `http://127.0.0.1:${server.httpServer.address().port}/?game-test=1`;
let trace;
let chosenGpu;

try {
  const lock = JSON.parse(await readFile(join(here, 'package-lock.json'), 'utf8'));
  const sources = ['run.mjs', 'instrument.mjs', 'chrome_memory.py', 'tsconfig.json', 'package-lock.json', 'src/experiment.ts', 'src/native-worker.ts', 'src/arv-page.ts', 'src/arv-work.ts', 'src/mesh-work.ts'];
  const identity = createHash('sha256');
  for (const name of sources) identity.update(name).update(await readFile(join(here, name)));
  const env = {
    git: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim(),
    standSha256: identity.digest('hex'), node: process.version, os: `Windows ${release()}`,
    cpu: cpus()[0].model.trim(), ramBytes: totalmem(), logicalCpus: cpus().length,
    power: execFileSync('powercfg.exe', ['/getactivescheme'], { encoding: 'utf8' }).trim().split('(').at(-1).replace(')', ''),
    packages: Object.fromEntries(Object.entries(lock.packages).filter(([path]) => /^node_modules\/(?:@arv\/threads(?:-check)?|@voxkera\/[^/]+|@babylonjs\/core|vite|playwright|typescript)$/u.test(path)).map(([path, { version, integrity }]) => [path.slice(13), { version, integrity }])),
    consumerFiles: Object.fromEntries(await Promise.all(['index.html', 'src/main.ts', 'src/asset-family.ts', 'src/game-state.ts'].map(async name => [name, sha(await readFile(join(example, name)))]))),
    modes, orders: orders.slice(0, repeats), repeats, requests, transportRequests, transportRepeats, count, smoke, captureOnly, hashes, memoryMax, memoryIntervalMs, viewport, renderer,
    thresholds: { p95Ms: 50, p99Ms: 100, improvement: 0.10, wins: 2, additionalPrivateMiB: 32 },
  };
  await withGame(async ({ browser, page, gpu }) => {
    env.browser = browser.version();
    env.gpu = gpu;
    trace = await capture(page);
    await writeFile(join(destination, 'trace.json.gz'), gzipSync(JSON.stringify(trace)));
    await writeFile(join(destination, 'environment.json'), `${JSON.stringify(env, null, 2)}\n`);
    console.log(`H01-05 PASS · ${trace.requests.length} template calls captured, ${trace.restartCalls} on restart`);
  }, true);

  if (!captureOnly) {
    const captured = trace.requests.find(item => item.request?.startsWith('import-'));
    const parts = captured.parts.map(({ name, voxels }) => ({ name, voxels }));
    const expected = captured.parts.map(({ name, mesh }) => ({ name, mesh }));
    const transportOrder = ['D', 'F', 'C'];
    for (let repetition = 1; repetition <= transportRepeats; repetition++) {
      for (const mode of transportOrder) {
        await withGame(async ({ page }) => {
          await open(page, mode);
          await evaluate(page, input => globalThis.__h01.transport(input.parts, input.expected, 3), { parts, expected });
          const rows = await evaluate(page, input => globalThis.__h01.transport(input.parts, input.expected, input.count), { parts, expected, count: transportRequests });
          for (const [index, row] of rows.entries()) await record('transport.ndjson', { mode, repetition, index, ...row });
          console.log(`H01-06 ${repetition}/${transportRepeats} ${mode} PASS · ${rows.length} exact geometry deliveries`);
        });
      }
      transportOrder.push(transportOrder.shift());
    }

    for (let repetition = 1; repetition <= repeats; repetition++) {
      const order = orders[repetition - 1];
      for (const mode of order) {
        await withGame(async ({ page, system, gpu }) => {
          const memory = await startMemory(system);
          const base = { repetition, mode };
          let errors;
          try {
            const before = await gameState(page);
            const readyMs = await open(page, mode);
            await evaluate(page, () => globalThis.__h01.setCapture(true));
            await imported(page, 1);
            const checked = await evaluate(page, expected => {
              const trace = globalThis.__h01.takeTrace();
              if (trace.length !== 1) throw new Error('Expected one live template');
              globalThis.__h01.assertGeometry(expected, trace[0].parts);
              globalThis.__h01.setCapture(false);
              return trace[0].parts.length;
            }, expected);
            assert.equal(checked, parts.length);

            const race = await evaluate(page, async ({ older, owl, expected }) => {
              const lab = globalThis.__h01;
              lab.setCapture(true);
              const race = await lab.race(older, owl);
              lab.setCapture(false);
              const templates = lab.takeTrace();
              const accepted = templates.find(item => item.request === 'newer');
              const stale = templates.find(item => item.request === 'older');
              if (templates.length !== 2 || !accepted || !stale) throw new Error('Both requests must build a template');
              lab.assertGeometry(expected, accepted.parts);
              if (!stale.parts.some((part, index) => part.mesh.colors.some((value, offset) => value !== expected[index].mesh.colors[offset]))) {
                throw new Error('The stale request did not produce distinct colors');
              }
              return race;
            }, { ...buffers, expected });
            assert.equal(race.accepted.hash, hashes.owl);
            assert.equal(race.stale.hash, hashes.older);
            sameResources(before, await gameState(page));
            const warm = await imported(page, smoke ? 2 : 12);
            checkRows(warm, expected.length, trace.importedOwl.numericBytes);
            memory.phase = 'steady';
            await memory.capture();
            const started = performance.now();
            for (let from = 0; from < requests; from += 25) {
              const rows = await imported(page, Math.min(25, requests - from));
              checkRows(rows, expected.length, trace.importedOwl.numericBytes);
              for (const [index, row] of rows.entries()) await record('imports.ndjson', { ...base, index: from + index, ...row });
            }
            const elapsedMs = performance.now() - started;
            await memory.capture();
            sameResources(before, await gameState(page));
            await record('checks.ndjson', { ...base, readyMs, elapsedMs, gpu, liveWorkers: page.workers().length, race, checked });
            console.log(`H01-07 ${repetition}/${repeats} ${mode} PASS · ${requests} rendered imports`);
          } catch (error) {
            errors = error;
            throw error;
          } finally {
            try {
              for (const row of await memory.stop()) await record('memory.ndjson', { ...base, ...row });
            } catch (error) {
              if (!errors) throw error;
            }
          }
        });
      }
    }
  }
} finally {
  await new Promise((resolve, reject) => server.httpServer.close(error => error ? reject(error) : resolve()));
}

function sha(bytes) { return createHash('sha256').update(bytes).digest('hex'); }

async function assets() {
  const owl = await readFile(join(example, 'public/assets/studio-owl.json'));
  const cell = await readFile(join(example, 'public/assets/cell.json'));
  const alternate = JSON.parse(owl);
  alternate.palette[0].color = [0.7, 0.1, 0.1];
  const older = Buffer.from(JSON.stringify(alternate));
  assert.notEqual(sha(owl), sha(older));
  return { buffers: { owl: [...owl], older: [...older] }, hashes: { owl: sha(owl), cell: sha(cell), older: sha(older) } };
}

async function evaluate(page, fn, data) {
  let timer;
  try {
    return await Promise.race([page.evaluate(fn, data), new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('Timed out waiting for consumer measurement')), 90_000);
    })]);
  } finally { clearTimeout(timer); }
}

async function withGame(action, captureBoot = false) {
  const args = renderer === 'swiftshader' ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : [];
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args });
  try {
    const context = await browser.newContext({ viewport });
    if (captureBoot) await context.addInitScript(() => { globalThis.__h01CaptureOnBoot = true; });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    const response = await page.goto(url, { waitUntil: 'load' });
    assert.equal(response.headers()['cross-origin-opener-policy'], 'same-origin');
    assert.equal(response.headers()['cross-origin-embedder-policy'], 'require-corp');
    await page.waitForFunction(hash => globalThis.crossOriginIsolated && document.body.dataset.gameReady === hash &&
      !document.querySelector('#asset-import').disabled && globalThis.__relay.state().ready, hashes.owl, { timeout: 30_000 });
    const system = await browser.newBrowserCDPSession();
    const info = await system.send('SystemInfo.getInfo');
    const gpu = info.gpu.auxAttributes?.glRenderer;
    if (renderer === 'swiftshader') assert.match(gpu ?? '', /SwiftShader/i, 'Expected the controlled renderer');
    else {
      assert.ok(gpu && !/SwiftShader|WARP|Basic Render|llvmpipe/i.test(gpu), `Hardware WebGL unavailable: ${gpu}`);
      assert.equal(info.gpu.featureStatus?.webgl, 'enabled', 'Hardware WebGL unavailable');
    }
    chosenGpu ??= gpu;
    assert.equal(gpu, chosenGpu, 'Renderer changed between sessions');
    await action({ browser, page, system, gpu });
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
}

function gameState(page) {
  return evaluate(page, () => globalThis.__relay.state());
}

function sameResources(before, after) {
  for (const key of ['meshes', 'nodes', 'materials', 'geometries', 'instances']) assert.equal(after[key], before[key], key);
  assert.equal(after.geometryShared, true);
}

async function capture(page) {
  const before = await gameState(page);
  assert.equal(before.geometryShared, true);
  assert.equal(before.instances, 3);
  const boot = await evaluate(page, () => globalThis.__h01.takeTrace());
  assert.deepEqual(boot.map(item => item.hash), [hashes.cell, hashes.owl]);
  await page.locator('#restart').click();
  const restartCalls = (await evaluate(page, () => globalThis.__h01.takeTrace())).length;
  assert.equal(restartCalls, 0);
  const [importedOwl] = await imported(page, 1);
  const requests = [...boot, ...await evaluate(page, () => globalThis.__h01.takeTrace())];
  assert.deepEqual(requests.map(item => item.hash), [hashes.cell, hashes.owl, hashes.owl]);
  for (const [index, part] of requests[1].parts.entries()) {
    const again = requests[2].parts[index];
    assert.deepEqual({ name: part.name, voxels: part.voxels, mesh: part.mesh }, { name: again.name, voxels: again.voxels, mesh: again.mesh });
  }
  assert.equal(importedOwl.status, 'frame');
  assert.equal(importedOwl.parts, requests[1].parts.length);
  sameResources(before, await gameState(page));
  return { requests, restartCalls, sharedInstances: before.instances, importedOwl };
}

function open(page, mode) {
  return evaluate(page, async input => {
    const started = performance.now();
    await globalThis.__h01.open(input.mode, input.count);
    return performance.now() - started;
  }, { mode, count });
}

function imported(page, count) {
  return evaluate(page, input => globalThis.__h01.imports(input.owl, input.count), { owl: buffers.owl, count });
}

function checkRows(rows, parts, numericBytes) {
  for (const row of rows) {
    assert.equal(row.hash, hashes.owl);
    assert.equal(row.status, 'frame');
    assert.equal(row.parts, parts);
    assert.equal(row.numericBytes, numericBytes);
    assert.ok(row.ms > 0 && row.templateMs >= row.meshWallMs);
  }
}

async function startMemory(system) {
  const meter = spawn('python', ['-u', join(here, 'chrome_memory.py')], { windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'] });
  const finished = new Promise((resolve, reject) => {
    meter.on('error', reject);
    meter.on('exit', code => code === 0 ? resolve() : reject(new Error(`Memory helper exited ${code}`)));
  });
  finished.catch(() => {});
  const lines = createInterface({ input: meter.stdout })[Symbol.asyncIterator]();
  const rows = [];
  const controller = { phase: 'warmup' };
  let active = true;
  let pending;
  let error;
  async function read() {
    const phase = controller.phase;
    const { processInfo } = await system.send('SystemInfo.getProcessInfo');
    const processes = new Map(processInfo.map(({ id, type }) => [id, type]));
    assert.ok([...processes.values()].includes('renderer'), 'No renderer in Chrome process list');
    meter.stdin.write(`${JSON.stringify([...processes.keys()])}\n`);
    const reply = await lines.next();
    if (reply.done) throw new Error('Missing memory sample');
    const stats = JSON.parse(reply.value).map(row => ({ ...row, type: processes.get(row.pid) }));
    const misses = stats.filter(row => row.error);
    const privateBytes = stats.reduce((sum, row) => sum + (row.privateBytes ?? 0), 0);
    const workingSetBytes = stats.reduce((sum, row) => sum + (row.workingSetBytes ?? 0), 0);
    rows.push({ phase, time: Date.now(), privateBytes, workingSetBytes, stats });
    assert.ok(misses.every(row => row.type !== 'browser' && row.type !== 'renderer'), 'Lost a Chrome process required for memory accounting');
    assert.ok(privateBytes <= memoryMax, 'Chrome private commit exceeded the experiment cap');
  }
  controller.capture = () => {
    if (error) return Promise.reject(error);
    if (!pending) pending = read().finally(() => { pending = undefined; });
    return pending;
  };
  const poll = (async () => {
    while (active) {
      await controller.capture();
      await delay(memoryIntervalMs);
    }
  })().catch(caught => { error = caught; });
  controller.stop = async () => {
    active = false;
    await poll;
    meter.stdin.end();
    await finished;
    if (error) throw error;
    return rows;
  };
  return controller;
}
