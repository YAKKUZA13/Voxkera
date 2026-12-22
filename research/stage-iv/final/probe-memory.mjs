import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { dirname, extname, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { chromium } from 'playwright';
import { installGpuCounters } from '../../../scripts/instance-gl-counters.mjs';

const { values } = parseArgs({ options: {
  'baseline-dist': { type: 'string' }, 'candidate-dist': { type: 'string' },
  'heap-parser': { type: 'string' }, 'baseline-flags': { type: 'string' }, 'candidate-flags': { type: 'string' },
  output: { type: 'string', default: 'research/stage-iv/final/s3-retained.json' },
  channel: { type: 'string', default: process.platform === 'win32' ? 'msedge' : undefined },
  blocks: { type: 'string', default: '1' },
  attempts: { type: 'string', default: '4' },
} });
for (const key of ['baseline-dist', 'candidate-dist', 'heap-parser', 'candidate-flags']) assert.ok(values[key], `Missing --${key}`);
const blockCount = Number(values.blocks), maxAttempts = Number(values.attempts);
assert.ok(Number.isInteger(blockCount) && blockCount >= 1 && blockCount <= 7);
assert.ok(Number.isInteger(maxAttempts) && maxAttempts >= 1 && maxAttempts <= 10);
const tick = 420, scopeId = 'cpu-geometry-shadow-plus-standalone-pose-plus-explicit-transport-plus-logical-webgl-buffer';
const out = resolve(values.output), parser = resolve(values['heap-parser']);
const { readGeometryHeap } = await import(pathToFileURL(parser).href);
const hash = data => createHash('sha256').update(data).digest('hex');
const flags = text => Object.fromEntries(new URLSearchParams(text?.replaceAll(',', '&')));
const config = { enemies: 1000, props: 10000, resolution: 1440, animation: 'partial',
  visible: 25, terrain: 'mass', effects: 'normal', seconds: 10, clock: 'worker' };
const baselineFlags = flags(values['baseline-flags']), candidateFlags = flags(values['candidate-flags']);
const anchor = /([A-Za-z_$][\w$]*)\.engine\.setHardwareScalingLevel\(1\)/g;

async function bundle(variant, directory, mode) {
  const dist = resolve(directory);
  const manifest = JSON.parse((await readFile(resolve(dist, 'bench-manifest.json'), 'utf8')).replace(/^\uFEFF/, ''));
  const scripts = Object.keys(manifest.bundle ?? {}).filter(file => /^assets\/scalability-[\w-]+\.js$/.test(file));
  assert.equal(scripts.length, 1, `Expected 1 manifest-tracked scalability entry in ${variant}`);
  const entry = scripts[0], original = await readFile(resolve(dist, entry));
  const sha256 = hash(original);
  assert.equal(sha256, manifest.bundle[entry], `Original entry hash mismatch for ${variant}`);
  const text = original.toString('utf8');
  const matches = [...text.matchAll(anchor)];
  assert.equal(matches.length, 1, `Expected exact diagnostic anchor in ${variant}`);
  const [call, renderer] = matches[0];
  const instrumented = text.replace(call, `(globalThis.__stageIvMemoryProbe.attach(${renderer}),${call})`);
  return { dist, manifest, mode, entry, sha256, anchor: call, instrumented, instrumentedSha256: hash(instrumented) };
}
const variants = {
  baseline: await bundle('baseline', values['baseline-dist'], baselineFlags),
  candidate: await bundle('candidate', values['candidate-dist'], candidateFlags),
};

function installProbe({ tick }) {
  const request = Worker.prototype.postMessage;
  let simulationWorker, declaredTransport, lastPacket, capture;
  let renderer, heldTick, missedTick;
  Worker.prototype.postMessage = function (...args) {
    const message = args[0];
    if (message?.kind === 'open' && message.setup) {
      simulationWorker = this;
      declaredTransport = message.transport ?? 'clone';
      this.addEventListener('message', ({ data }) => {
        if (data?.kind !== 'frame' && data?.kind !== 'compact') return;
        lastPacket = { kind: data.kind, nextTick: data.nextTick,
          retainedBinaryBytes: data.transport?.retainedBinaryBytes ?? null };
      });
    }
    return Reflect.apply(request, this, args);
  };
  window.__stageIvMemoryProbe = {
    attach(owner) {
      renderer = owner;
      const push = owner.pushSnapshot;
      owner.pushSnapshot = function (snapshot) {
        const result = Reflect.apply(push, this, arguments);
        if (heldTick !== undefined || missedTick !== undefined || snapshot.tick < tick) return result;
        if (snapshot.tick > tick) {
          missedTick = snapshot.tick;
          return result;
        }
        // The current RAF still applies events and submits the frame. Stop before the next RAF.
        heldTick = snapshot.tick;
        queueMicrotask(() => {
          renderer.engine.stopRenderLoop();
          if (simulationWorker) Reflect.apply(request, simulationWorker, [{ kind: 'pause', paused: true }]);
          capture = { snapshot, packet: lastPacket, transport: declaredTransport };
        });
        return result;
      };
    },
    progress() {
      return capture ? { ready: true, tick: heldTick } : { ready: false, missedTick };
    },
    inspect() {
      if (!capture) throw new Error('Memory checkpoint was not captured');
      const geometryArrays = [], seenArrays = new Set(), seenBacking = new Set(), matrixBacking = new Set();
      let geometryTypedBytes = 0, numberElements = 0, matrixAliasBytes = 0;
      const geometryIds = renderer.scene.geometries.map(geometry => geometry.id);
      function add(data, matrix) {
        if (!data) return;
        if (Array.isArray(data)) {
          if (seenArrays.has(data)) return;
          seenArrays.add(data);
          numberElements += data.length;
          geometryArrays.push(data);
          return;
        }
        const backing = ArrayBuffer.isView(data) ? data.buffer : data;
        if (!(backing instanceof ArrayBuffer)) throw new Error('Unexpected non-ArrayBuffer Geometry backing');
        if (matrix && !matrixBacking.has(backing)) {
          matrixBacking.add(backing);
          matrixAliasBytes += backing.byteLength;
        }
        if (seenBacking.has(backing)) return;
        seenBacking.add(backing);
        geometryTypedBytes += backing.byteLength;
        // The R12 heap classifier resolves these exact backing-store nodes.
        if (backing.byteLength > 0) geometryArrays.push(backing);
      }
      for (const geometry of renderer.scene.geometries) {
        for (const [kind, vertex] of Object.entries(geometry.getVertexBuffers() ?? {})) {
          add(vertex.getData(), /^world[0-3]$/.test(kind));
        }
        add(geometry.getIndices(), false);
      }
      window.__stageIvR12GeometryOwners = { geometry: geometryArrays };
      const batches = renderer.stageIvPackedBatches?.();
      if (!batches?.length || batches.some(batch => !Number.isSafeInteger(batch.poseBytes)))
        throw new Error('Missing comparable standalone packed-pose capacity');
      const poses = batches.reduce((sum, batch) => sum + batch.poseBytes, 0);
      const packedMatrixCapacityBytes = batches.reduce((sum, batch) => sum + batch.matrixCapacityBytes, 0);
      if (matrixAliasBytes < packedMatrixCapacityBytes) throw new Error('Packed matrix alias is missing from Geometry');
      const residentGl = window.__instanceGl?.read();
      if (!(residentGl?.residentBytes > 0)) throw new Error('Missing WebGL live-buffer counter');
      const { snapshot, transport, packet } = capture;
      if (packet?.nextTick !== tick + 1) throw new Error('Transport packet and applied checkpoint disagree');
      let explicitTransportBytes;
      if (transport === 'clone' && packet?.kind === 'frame') explicitTransportBytes = 0;
      else if (packet?.kind === 'compact' && Number.isSafeInteger(packet.retainedBinaryBytes))
        explicitTransportBytes = packet.retainedBinaryBytes;
      else throw new Error('Missing backing capacity for the observed snapshot transport');
      const authority = JSON.stringify(snapshot, (_key, value) => value && typeof value === 'object' && !Array.isArray(value)
        ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value);
      return { observedTick: heldTick, dungeonHash: snapshot.dungeonRevisionHash, fixtureIdentity: snapshot.contentHash,
        eventSequence: snapshot.eventSequence, authority, transport, packet, activeGeometryCount: geometryIds.length,
        numberArrays: seenArrays.size, numberElements, typedStores: seenBacking.size,
        geometryTypedBytes, poses, packedMatrixCapacityBytes, matrixAliasBytes, explicitTransportBytes, residentGl,
        hardware: renderer.engine.getGlInfo() };
    },
    release() {
      Reflect.deleteProperty(window, '__stageIvR12GeometryOwners');
      renderer.dispose();
      simulationWorker?.terminate();
      return { geometries: renderer.scene.geometries.length, meshes: renderer.scene.meshes.length,
        materials: renderer.scene.materials.length, gl: window.__instanceGl?.read() ?? null };
    },
  };
}

async function heapAtPause(page) {
  const cdp = await page.context().newCDPSession(page);
  const chunks = [];
  try {
    await cdp.send('HeapProfiler.enable');
    await cdp.send('HeapProfiler.collectGarbage');
    const heapUsage = await cdp.send('Runtime.getHeapUsage');
    cdp.on('HeapProfiler.addHeapSnapshotChunk', ({ chunk }) => chunks.push(chunk));
    await cdp.send('HeapProfiler.takeHeapSnapshot', { reportProgress: false });
    const text = chunks.join('');
    chunks.length = 0;
    const geometry = readGeometryHeap(JSON.parse(text)).geometry;
    assert.ok(geometry && !geometry.missing.length, 'At least one CPU Geometry owner is missing from CDP');
    return { geometry, heapUsage, sha256: hash(text), bytes: Buffer.byteLength(text) };
  } finally { await cdp.detach(); }
}

const contentTypes = { '.js': 'text/javascript', '.html': 'text/html', '.css': 'text/css' };
const server = createServer(async (req, res) => {
  try {
    const [, name, ...parts] = new URL(req.url, 'http://localhost').pathname.split('/');
    const variant = variants[name];
    if (!variant) return res.writeHead(404).end();
    const file = resolve(variant.dist, ...parts);
    if (!file.startsWith(variant.dist + sep) || !(await stat(file)).isFile()) return res.writeHead(404).end();
    res.writeHead(200, {
      'Content-Type': contentTypes[extname(file)] ?? 'application/octet-stream',
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
      'Cache-Control': 'no-store',
    });
    if (parts.join('/') === variant.entry) return res.end(variant.instrumented);
    createReadStream(file).pipe(res);
  } catch { res.writeHead(404).end(); }
});

const metadata = { schemaVersion: 1, seed: 1348, config, checkpoint: tick, scopeId,
  parserSha256: hash(await readFile(parser)), probeSha256: hash(await readFile(new URL(import.meta.url))),
  fixture: 'Stage IV S3 matched. No external keyboard inputs. Frozen at final render submit of tick 420.',
  variants: Object.fromEntries(Object.entries(variants).map(([name, value]) => [name, {
    dist: relative(dirname(out), value.dist).replaceAll('\\', '/'), manifest: value.manifest, flags: value.mode,
    entry: value.entry, originalEntrySha256: value.sha256, patchedEntrySha256: value.instrumentedSha256, anchor: value.anchor,
  }])),
  excluded: ['untracked JS object graphs and allocator metadata', 'textures, physical GPU and driver telemetry', 'browser transport internals'],
  trials: [], retries: [],
};
await mkdir(dirname(out), { recursive: true });
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
let browser;
try {
  browser = await chromium.launch({ channel: values.channel,
    args: process.platform === 'win32' ? ['--use-angle=d3d11'] : [] });
  metadata.browser = browser.version();
  for (let block = 0; block < blockCount; block++) {
    for (const variant of block % 2 ? ['candidate', 'baseline'] : ['baseline', 'candidate']) {
      let captured = false;
      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        const page = await browser.newPage({ viewport: { width: 2560, height: 1440 }, deviceScaleFactor: 1 });
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        try {
          await page.addInitScript(installGpuCounters, { canvasId: null });
          await page.addInitScript(installProbe, { tick });
          const url = new URL(`http://127.0.0.1:${server.address().port}/${variant}/scalability.html`);
          url.search = new URLSearchParams({ ...config, ...variants[variant].mode, stageIvAudit: 'on' });
          await page.goto(url.href);
          await page.waitForFunction(() => {
            const progress = window.__stageIvMemoryProbe?.progress();
            return progress?.ready || progress?.missedTick !== undefined;
          }, null, { timeout: 25_000 });
          assert.deepEqual(errors, []);
          const progress = await page.evaluate(() => window.__stageIvMemoryProbe.progress());
          if (!progress.ready) {
            metadata.retries.push({ variant, block, attempt, ...progress });
            continue;
          }
          assert.equal(progress.tick, tick);
          const { authority, ...observation } = await page.evaluate(() => window.__stageIvMemoryProbe.inspect());
          const heap = await heapAtPause(page);
          assert.equal(observation.numberArrays, heap.geometry.arrayCount, 'Geometry number[] owner count mismatch');
          assert.equal(observation.geometryTypedBytes, heap.geometry.arrayBufferBackingBytes, 'Geometry backing size mismatch');
          const cleanup = await page.evaluate(() => window.__stageIvMemoryProbe.release());
          assert.deepEqual(errors, []);
          assert.deepEqual([cleanup.geometries, cleanup.meshes, cleanup.materials], [0, 0, 0]);
          const domains = {
            geometryCpuBytes: heap.geometry.numberHeadersBytes + heap.geometry.numberElementsBytes + heap.geometry.arrayBufferBackingBytes,
            standalonePoseBytes: observation.poses, matrixAliasBytes: observation.matrixAliasBytes,
            explicitTransportBytes: observation.explicitTransportBytes,
            logicalWebglBufferBytes: observation.residentGl.residentBytes,
          };
          const trial = { block, variant, config, seed: 1348, scopeId, attempt, ...observation,
            authoritySha256: hash(authority), domains, heap, cleanup };
          const other = metadata.trials.find(row => row.block === block && row.variant !== variant);
          if (other) for (const key of ['dungeonHash', 'fixtureIdentity', 'authoritySha256'])
            assert.equal(trial[key], other[key], `Checkpoint mismatches the other variant: ${key}`);
          metadata.trials.push(trial);
          await writeFile(out, JSON.stringify(metadata, null, 2) + '\n');
          console.log(`R1/R2/R12 memory ${variant} block=${block + 1} tick=${tick}: ${JSON.stringify(domains)}`);
          captured = true;
          break;
        } finally { await page.close(); }
      }
      assert.ok(captured, `Exact published tick ${tick} coalesced in every attempt for ${variant}`);
    }
  }
} finally {
  await writeFile(out, JSON.stringify(metadata, null, 2) + '\n');
  await browser?.close();
  await new Promise(resolve => server.close(resolve));
}
