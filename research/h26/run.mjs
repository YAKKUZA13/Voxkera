import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cpus, release, totalmem } from 'node:os';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { once } from 'node:events';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { execute } from './work.mjs';

const shapes = { query: [1, 16, 96], mesh: [8, 16, 32], model: [1, 2, 4] };
const profiles = ['steady', 'burst', 'overload', 'worker-outage', 'slow-publish'];
const policies = ['actual', 'main', 'worker', 'threshold', 'cost', 'adaptive', 'oracle'];
const recipe = readFileSync('examples/character/public/characters/black-gold-knight.json', 'utf8');
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const key = ({ kind, ordinal }) => `${kind}:${ordinal}`;
const p = (values, q) => values.slice().sort((a, b) => a - b)[Math.ceil(values.length * q) - 1];
const out = process.argv[2] ?? 'research/h26/results';
mkdirSync(out, { recursive: true });

async function worker() {
  const begin = performance.now();
  const instance = new Worker(new URL('./work.mjs', import.meta.url));
  await once(instance, 'online');
  const setup = performance.now() - begin;
  return { instance, setup };
}

async function measure(block, heldOut) {
  const { instance, setup } = await worker();
  const rows = [];
  try {
    for (const [kind, sizes] of Object.entries(shapes)) {
      for (const [ordinal, base] of sizes.entries()) {
        const size = heldOut && kind !== 'model' ? Math.round(base * (block % 2 ? .85 : 1.15)) : base;
        const job = { kind, ordinal, size, seed: (heldOut ? 9101 : 1103) + 71 * block, recipe: kind === 'model' ? recipe : undefined };
        const local = [];
        const remote = [];
        const workerOverhead = [];
        let fingerprint;
        let bytes;
        for (let n = 0; n < 8; n++) {
          const runLocal = () => {
            const start = performance.now();
            const value = execute(job);
            const time = performance.now() - start;
            fingerprint = hash(value);
            bytes = Buffer.byteLength(JSON.stringify(value));
            if (n) local.push(time);
          };
          const runWorker = async () => {
            const receive = once(instance, 'message');
            const start = performance.now();
            instance.postMessage(job);
            const [{ result, compute }] = await receive;
            const total = performance.now() - start;
            if (n) {
              remote.push(total);
              workerOverhead.push(Math.max(0, total - compute));
            }
            return hash(result);
          };
          let remoteHash;
          if ((n + block) % 2 === 0) {
            runLocal();
            remoteHash = await runWorker();
          } else {
            remoteHash = await runWorker();
            runLocal();
          }
          assert.equal(remoteHash, fingerprint, `${kind} ${size} worker parity`);
        }
        rows.push({ kind, ordinal, size, fingerprint, bytes, main: p(local, .5), worker: p(remote, .5),
          local, remote, workerOverhead, setup });
      }
    }
  } finally { await instance.terminate(); }
  return rows;
}

function replay(rows, staticCosts, policy, mode, seed) {
  const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
  const randomOrder = Array.from({ length: 270 }, (_, id) => {
    const row = rows[Math.floor(random() * rows.length)];
    const arrival = mode === 'burst' ? Math.floor(id / 30) * 140 + (id % 30) * .5 :
      id * (mode === 'steady' ? 8 : mode === 'overload' ? 1 : 4);
    return { ...row, id, arrival,
      deadline: row.kind === 'query' ? 17 : 100 };
  });
  const estimates = new Map(staticCosts);
  const previous = new Map();
  const lanes = { main: 0, worker: 0 };
  const pending = [];
  const history = [];
  let highWater = 0;
  let switches = 0;
  let finish = 0;
  let maxMainSlice = 0;
  let workerStarted = false;
  const capacity = 32 * 1024 * 1024;
  const decision = [];
  for (const job of randomOrder) {
    const available = mode !== 'worker-outage' || job.id < 80 || job.id >= 155;
    if (mode === 'worker-outage' && job.id === 155) workerStarted = false;
    for (let i = pending.length - 1; i >= 0; i--) {
      if (pending[i].ready <= job.arrival) pending.splice(i, 1);
    }
    const reserved = pending.reduce((total, item) => total + item.bytes, 0);
    const startDecision = performance.now();
    const name = key(job);
    const known = estimates.get(name);
    const old = previous.get(name);
    const publish = mode === 'slow-publish' ? 12 : 1;
    const canOffload = available && pending.length < 24 && job.bytes + reserved <= capacity;
    const predicted = policy === 'oracle' ? job : known;
    const begin = backend => Math.max(job.arrival, lanes[backend]);
    const startup = backend => backend === 'worker' && !workerStarted ? job.setup : 0;
    const score = backend => begin(backend) + predicted[backend] + startup(backend) +
      (backend === 'main' && job.kind !== 'query' ? Math.max(0, predicted.main - 4) : 0);
    let backend = 'main';
    if (canOffload) {
      if (policy === 'worker' || policy === 'actual' && job.kind === 'model') backend = 'worker';
      if (policy === 'threshold' && known.worker < known.main) backend = 'worker';
      if (['cost', 'adaptive', 'oracle'].includes(policy)) {
        backend = score('worker') < score('main') ? 'worker' : 'main';
        if (policy === 'adaptive' && old && old.backend !== backend &&
            (job.id - old.changed < 3 || score(old.backend) - score(backend) < 1)) backend = old.backend;
      }
    }
    if (old && old.backend !== backend) switches++;
    previous.set(name, { backend, changed: !old || old.backend !== backend ? job.id : old.changed });
    decision.push(performance.now() - startDecision);
    const started = begin(backend);
    lanes[backend] = started + startup(backend) + job[backend];
    if (backend === 'worker') workerStarted = true;
    else maxMainSlice = Math.max(maxMainSlice, job.main);
    const ready = lanes[backend] + publish;
    if (backend === 'worker') pending.push({ ready, bytes: job.bytes });
    highWater = Math.max(highWater, reserved + (backend === 'worker' ? job.bytes : 0));
    if (policy === 'adaptive') {
      estimates.set(name, { ...known, [backend]: .85 * known[backend] + .15 * job[backend] });
    }
    history.push({ id: job.id, kind: job.kind, ordinal: job.ordinal, backend, ready,
      queue: started - job.arrival, latency: ready - job.arrival, miss: ready - job.arrival > job.deadline,
      hash: job.fingerprint, reason: canOffload ? policy : available ? 'reservation' : 'unavailable' });
    finish = Math.max(finish, ready);
  }
  assert.equal(new Set(history.map(item => item.id)).size, randomOrder.length);
  assert.ok(highWater <= capacity);
  const latency = history.map(item => item.latency);
  return { policy, mode, history, highWater, switches, decisionMs: p(decision, .95),
    maxMainSlice,
    readyP95: p(latency, .95), readyP99: p(latency, .99),
    queryP95: p(history.filter(item => item.kind === 'query').map(item => item.latency), .95),
    misses: history.filter(item => item.miss).length, throughput: history.length * 1000 / finish };
}

async function cancellationCheck() {
  const { instance } = await worker();
  const job = { kind: 'mesh', size: 32, seed: 42091 };
  let accepts = true;
  let published = 0;
  instance.on('message', () => { if (accepts) published++; });
  instance.postMessage(job);
  accepts = false;
  await instance.terminate();
  const fallbackHash = hash(execute(job));
  const next = await worker();
  try {
    const receive = once(next.instance, 'message');
    next.instance.postMessage(job);
    const [{ result }] = await receive;
    assert.equal(hash(result), fallbackHash);
    assert.equal(published, 0);
    return { cancelledPublication: published, fallbackHash };
  } finally { await next.instance.terminate(); }
}

const cancellation = await cancellationCheck();
const calibration = await measure(0, false);
const staticCosts = new Map(calibration.map(row => [key(row), { main: row.main, worker: row.worker }]));
const blocks = [];
for (let block = 0; block < 7; block++) {
  const heldOut = await measure(block, true);
  const results = [];
  for (const mode of profiles) {
    const controls = policies.map(policy => replay(heldOut, staticCosts, policy, mode, 42091 + block * 2309));
    const fingerprint = hash(controls[0].history.map(item => item.hash));
    for (const control of controls) assert.equal(hash(control.history.map(item => item.hash)), fingerprint);
    results.push(...controls);
  }
  blocks.push({ block, heldOut, results });
  console.log(`H26 block ${block + 1}/7: ${results.length} replays`);
}
const summary = Object.fromEntries(profiles.map(mode => [mode, Object.fromEntries(policies.map(policy => {
  const rows = blocks.map(block => block.results.find(item => item.mode === mode && item.policy === policy));
  const metrics = ['readyP95', 'readyP99', 'queryP95', 'throughput', 'misses', 'highWater', 'switches',
    'decisionMs', 'maxMainSlice'];
  return [policy, Object.fromEntries(metrics.map(metric => [metric, p(rows.map(row => row[metric]), .5)]))];
}))]));
const staticPolicies = ['actual', 'main', 'worker', 'threshold'];
const evidence = Object.fromEntries(profiles.map(mode => {
  const best = staticPolicies.reduce((a, b) => summary[mode][a].readyP95 < summary[mode][b].readyP95 ? a : b);
  const comparisons = blocks.map(block => {
    const baseline = block.results.find(item => item.mode === mode && item.policy === best);
    const candidate = block.results.find(item => item.mode === mode && item.policy === 'adaptive');
    return { block: block.block, improvement: 1 - candidate.readyP95 / baseline.readyP95,
      throughputRatio: candidate.throughput / baseline.throughput };
  });
  return [mode, { best, comparisons, gateBlocks: comparisons.filter(row =>
    row.improvement >= .15 && row.throughputRatio >= .95).length }];
}));
writeFileSync(join(out, 'environment.json'), JSON.stringify({ cpu: cpus()[0]?.model, os: release(), ram: totalmem(),
  node: process.version, modelRecipeSha: hash(recipe), profiles, policies, shapes }, null, 2));
writeFileSync(join(out, 'trials.json'), JSON.stringify({ calibration, blocks }));
writeFileSync(join(out, 'summary.json'), JSON.stringify({ summary, evidence, cancellation }, null, 2));
