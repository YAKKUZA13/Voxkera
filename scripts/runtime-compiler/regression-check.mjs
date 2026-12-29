import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { decodePng } from '../png-visual-gate.cjs';

const json = (file) => JSON.parse(readFileSync(file, 'utf8'));
const sum = (items, fn) => items.reduce((n, x) => n + fn(x), 0);
export function metrics(values) {
  const list = values.filter((n) => n != null).sort((a, b) => a - b);
  assert(
    list.every((x) => Number.isFinite(x) && x >= 0),
    'Invalid sample',
  );
  const p = (q) => list[Math.ceil(q * list.length) - 1] ?? null;
  return { samples: list.length, p50: p(0.5), p95: p(0.95), p99: p(0.99) };
}
export function compareFrames(a, b) {
  assert.deepEqual([a.width, a.height], [b.width, b.height]);
  let changed = 0,
    maxDelta = 0,
    foreground = 0;
  for (let i = 0; i < a.width * a.height; i++) {
    let delta = 0,
      contrast = 0;
    for (let c = 0; c < 3; c++) {
      const x = a.pixels[i * a.channels + c],
        y = b.pixels[i * b.channels + c];
      delta = Math.max(delta, Math.abs(x - y));
      contrast = Math.max(contrast, Math.abs(x - a.pixels[c]));
    }
    if (contrast > 4) foreground++;
    if (delta) changed++;
    maxDelta = Math.max(delta, maxDelta);
  }
  assert(foreground > 0, 'Blank reference frame');
  return { changed, maxDelta, foreground };
}
export function checkInputs(a, b) {
  assert(a.hardware?.renderer && a.size && a.models.length, 'Missing environment');
  for (const key of [
    'hardware',
    'size',
    'config',
    'seed',
    'dungeonHash',
    'revision',
    'role',
    'clip',
    'damage',
    'poses',
    'shots',
  ])
    assert.deepEqual(a[key], b[key], key);
  assert.deepEqual(
    a.models.map((m) => [m.id, m.meshes]),
    b.models.map((m) => [m.id, m.meshes]),
    'model mismatch',
  );
  assert.equal(a.cleanup.glBytes, b.cleanup.glBytes, 'Different GL residue');
  for (const v of [a, b]) {
    assert.equal(v.cleanup.meshes, 0);
    assert.equal(v.cleanup.materials, 0);
    for (const [name, n] of Object.entries(v.cleanup)) {
      // Fixture props are external to character ownership. Require independent
      // evidence for every residual byte, and keep those bytes in the report.
      if (name === 'glBytes' && v.remainingPropBytes) {
        assert.equal(v.remainingPropBytes, v.config.props * 64, 'Unexpected fixture reservation');
        assert.equal(n, v.remainingPropBytes, 'Unaccounted WebGL buffer');
      } else assert.equal(n, 0, 'Resource ' + name);
    }
    if (v.snapshotTransport) {
      assert.equal(v.snapshotTransport.actual, 'transfer');
      const delivery = v.snapshotTransport.reliableDelivery;
      assert.equal(delivery.received, delivery.applied, 'Event delivery');
    }
  }
}
// Validate against the Stage IV workload as well as the other arm. A pair
// with the same accidental fallback on both sides is not a valid replay.
export function checkWorkload(id, r, proof) {
  if (id.endsWith('-Astra')) {
    assert.equal(r.seed, 42);
    assert.equal(r.role, 'frost-warden');
    assert.deepEqual(r.size, [960, 720]);
    assert(r.revision && r.clip && r.poseDelta > 0.001);
    for (const [from, to] of [
      ['player', 'boss'],
      ['boss', 'player'],
    ])
      assert(
        r.damage.some((e) => e.sourceId === from && e.targetId === to),
        'Missing combat exchange',
      );
    return;
  }
  const config = r.config;
  const expected = {
    S1: [100, 1000, 720, 'full', 100, 'static'],
    S2: [300, 1000, 720, 'full', 100, 'static'],
    S3: [1000, 10000, 1440, 'partial', 25, 'mass'],
  }[id];
  assert.deepEqual(
    [
      config.enemies,
      config.props,
      config.resolution,
      config.animation,
      config.visible,
      config.terrain,
    ],
    expected,
    'Stage workload',
  );
  assert.equal(r.seed, 1348);
  assert(r.dungeonHash);
  assert.deepEqual(r.size, [(config.resolution * 16) / 9, config.resolution]);
  assert.equal(config.seconds, 10);
  assert.equal(config.rigs, 'packed');
  assert.equal(config.clock, proof ? 'coupled' : 'worker');
  if (proof) {
    for (const s of r.samples) {
      assert.equal(s.stats.packedRigs, config.enemies);
      assert.equal(
        sum(s.packed, (m) => m.renderedActors),
        config.enemies,
      );
    }
  } else {
    assert.equal(r.peakEnemies, config.enemies);
    assert(r.simulationTick > 0 && r.simulatedTicks > 0);
    assert.equal(r.simulatedTicks, r.simulation.samples);
    assert.equal(r.skippedTicks, 0);
  }
}
export function checkTrace(a, b, count) {
  for (const x of [a, b]) {
    assert.equal(x.length, count, 'Incomplete trace');
    x.forEach(([tick, state, events], i) => {
      assert.equal(tick, i, 'Tick gap');
      assert(state && events, 'Missing state or event hash');
    });
  }
  assert.deepEqual(a, b, 'Simulation changed');
}
export function proofIssues(frames) {
  const issues = [];
  for (const f of frames) {
    if (f.changed) issues.push([f.name, 'rgb']);
    if (f.triangles[0] !== f.triangles[1]) issues.push([f.name, 'geometry']);
    if (f.draws[1] > f.draws[0]) issues.push([f.name, 'draws']);
  }
  if (!frames.some((f) => f.draws[1] < f.draws[0])) issues.push(['all', 'no gain']);
  return issues;
}
function times(r) {
  const frames = r.frames;
  if (frames) {
    assert.equal(frames.length, 119);
    frames.forEach((x, i) => assert.equal(i, x.tick));
  }
  const frame = metrics(r.rawFrames ?? frames.map((x) => x.dt)),
    cpu = metrics(r.rawCpu ?? frames.map((x) => x.cpu)),
    gpu = metrics(r.rawGpu ?? frames.map((x) => x.gpu));
  assert(frame.samples && cpu.samples, 'Missing timings');
  if (!frames) {
    assert.deepEqual(frame, r.frame);
    assert.deepEqual(cpu, r.cpu);
    assert.deepEqual(gpu, r.gpu);
  }
  const heap = (r.heap ?? frames).map((x) => x.used ?? x.heap).filter(Number.isFinite);
  return {
    frame,
    cpu,
    gpu,
    firstMs: r.arenaToFirstFrameMs ?? r.firstMs,
    peakSampledHeap: heap.length ? Math.max(...heap) : null,
    compileMs: sum(r.models, (m) => m.compileMs),
    templateMs: sum(r.models, (m) => m.templateMs),
    modelBytes: sum(r.models, (m) => m.geometryBytes),
    observedTicks: r.simulatedTicks ?? frames.length,
    lastTick: r.simulationTick,
    skipped: r.skippedTicks,
    elapsedMs: r.elapsedMs,
    simulation: r.simulation,
    eventDelivery: r.snapshotTransport?.reliableDelivery,
    peakEnemies: r.peakEnemies,
  };
}
const delta = (a, b) => (a > 0 && b != null ? (b / a - 1) * 100 : null);
export function checkFolder(dir) {
  const m = json(join(dir, 'manifest.json'));
  const proof = m.task.includes('proof'),
    boss = m.task.includes('boss');
  const cases = boss ? ['5-Astra', '6-Astra'] : ['S1', 'S2', 'S3'];
  assert.equal(m.runs.length, m.pairs * cases.length * 2, 'Incomplete run');
  assert(m.pairs >= 1);
  const results = [];
  const hardware = m.runs[0].hardware;
  assert.equal(
    /swiftshader|llvmpipe|software|lavapipe|basic render/i.test(hardware.renderer),
    m.device === 'software',
    'Backend mismatch',
  );
  for (let block = 0; block < m.pairs; block++)
    for (const id of cases) {
      const rows = m.runs.filter((r) => r.id === id && r.block === block);
      assert.deepEqual(
        rows.map((r) => r.arm),
        (block + cases.indexOf(id)) % 2 ? ['candidate', 'baseline'] : ['baseline', 'candidate'],
        'Missing or reordered pair',
      );
      if (boss) assert(rows[0].source && rows[0].source === rows[1].source, 'Boss input changed');
      const [a, b] = ['baseline', 'candidate'].map((arm) => {
        const run = rows.find((r) => r.arm === arm);
        assert(run.complete && !run.errors.length, 'Failed ' + run.label);
        assert.equal(run.label, [id, block, arm].join('-'));
        const data = json(join(dir, run.label + '.json'));
        assert.deepEqual(data.hardware, hardware, 'Mixed adapters');
        checkWorkload(id, data, proof);
        return data;
      });
      checkInputs(a, b);
      const item = {
        block,
        id,
        first: rows[0].arm,
        seed: a.seed,
        dungeon: a.dungeonHash ?? a.revision,
        source: rows[0].source,
      };
      if (proof) {
        item.ticks = boss ? 119 : 61;
        item.cleanup = [a.cleanup, b.cleanup];
        item.remainingPropBytes = a.remainingPropBytes;
        checkTrace(a.trace, b.trace, item.ticks);
        const ticks = boss ? [4, 20, 83, 96, 118] : [0, 20, 60];
        assert.deepEqual(
          a.shots,
          boss ? ['arena', 'hit', 'windup', 'impact', 'recovery'] : ticks.map(String),
        );
        for (const x of [a, b])
          assert.deepEqual(
            x.samples.map((s) => s.tick),
            ticks,
          );
        item.frames = a.shots.map((name, i) => {
          const left = a.samples[i],
            right = b.samples[i];
          for (const s of [left, right]) {
            assert(s.drawCalls > 0 && s.triangles > 0);
            assert.equal(s.babylon, s.drawCalls, 'Babylon/WebGL mismatch');
          }
          const load = (arm) =>
            decodePng(readFileSync(join(dir, [id, block, arm, name].join('-') + '.png')));
          const leftPng = load('baseline');
          assert.deepEqual([leftPng.width, leftPng.height], a.size);
          const diff = compareFrames(leftPng, load('candidate'));
          return {
            name,
            tick: ticks[i],
            ...diff,
            draws: [left.drawCalls, right.drawCalls],
            triangles: [left.triangles, right.triangles],
            glBytes: [left.residentBytes, right.residentBytes],
          };
        });
        item.issues = proofIssues(item.frames);
      } else {
        const x = times(a),
          y = times(b);
        Object.assign(item, {
          baseline: x,
          candidate: y,
          percent: {
            p95: delta(x.frame.p95, y.frame.p95),
            p99: delta(x.frame.p99, y.frame.p99),
            cpu95: delta(x.cpu.p95, y.cpu.p95),
            cpu99: delta(x.cpu.p99, y.cpu.p99),
            timer95: delta(x.gpu.p95, y.gpu.p95),
            timer99: delta(x.gpu.p99, y.gpu.p99),
            modelBytes: delta(x.modelBytes, y.modelBytes),
            template: delta(x.templateMs, y.templateMs),
            first: delta(x.firstMs, y.firstMs),
            heap: delta(x.peakSampledHeap, y.peakSampledHeap),
          },
        });
      }
      results.push(item);
    }
  return {
    task: m.task,
    device: m.device,
    hardware,
    browser: m.browser,
    game: m.game,
    engine: m.engine,
    results,
  };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const dirs = process.argv.slice(2);
  assert(dirs.length, 'Pass one or more RC-06 output directories');
  let reference;
  const manifests = new Map();
  for (const dir of dirs) {
    const report = checkFolder(dir);
    const key = report.task.startsWith('boss') ? 'boss' : 'stage';
    const manifest = json(join(dir, 'manifest.json')).manifest;
    if (manifests.has(key))
      assert.deepEqual(manifest, manifests.get(key), 'Different proof and timed builds');
    manifests.set(key, manifest);
    const { results, task, ...env } = report;
    reference ??= env;
    assert.deepEqual(env, reference, 'Incompatible experiments');
    writeFileSync(join(dir, 'summary.json'), JSON.stringify(report, null, 2) + '\n');
    for (const pair of results) {
      if (pair.frames) {
        if (pair.issues.length) {
          console.error('Regression', pair.id, pair.issues);
          process.exitCode = 1;
        }
        console.log(
          task,
          pair.id,
          pair.block,
          pair.ticks,
          'ticks',
          pair.frames.map((x) => [x.name, x.changed, ...x.draws, ...x.triangles]),
        );
      } else
        console.log(
          task,
          pair.id,
          pair.block,
          pair.baseline.frame.samples,
          pair.candidate.frame.samples,
          pair.percent,
        );
    }
  }
}
