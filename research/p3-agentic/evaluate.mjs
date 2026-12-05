import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { analyze, verifyIntervention } from './analyze.mjs';
import { codexTurn } from './codex-turn.mjs';
import { budget, corpus, directory, hash, modes, observeTool, schedule, variants } from './protocol.mjs';
import { chrome, openReplay, serveReplay } from './replay.mjs';
import { resultsRoot } from './result-path.mjs';

const phase = process.argv[2];
assert.ok(['calibration', 'held-out'].includes(phase));
const output = join(resultsRoot, phase);
const verified = ['analyze.mjs', 'judge.mjs', 'protocol.mjs', 'diagnosis.txt', 'answer.schema.json'];
const frozen = join(resultsRoot, 'freeze.json');
const fingerprints = Object.fromEntries(await Promise.all(verified.map(async file => [file, hash(await readFile(join(directory, file)))])));
const rows = new Map(await Promise.all(corpus(phase).map(async row => [row.id, JSON.parse(await readFile(join(output, `${row.id}.json`), 'utf8'))])));
const json = (file, value) => writeFile(file, `${JSON.stringify(value, null, 2)}\n`, { flag: 'wx' });

if (phase === 'calibration') {
  const checks = [...rows.values()].map(row => ({ id: row.id, family: row.family, observed: verifyIntervention(row),
    predicted: analyze(row.reports).family }));
  assert.ok(checks.every(row => row.family === row.predicted));
  assert.equal(analyze({ baseline: {}, incident: {}, recovery: {} }).family, 'undetermined');
  for (const row of rows.values()) {
    const masked = structuredClone(row.reports);
    const field = { main: 'input', resources: 'ownership', upload: 'upload', queue: 'scheduling', allocation: 'allocation', prepared: 'publication' }[row.family];
    delete masked.incident[field];
    assert.equal(analyze(masked).family, 'undetermined');
  }
  await json(frozen, { utc: new Date().toISOString(), fingerprints, checks, budget, schedule: schedule(corpus('held-out')) });
  console.log('FROZEN: six calibration controls identified and insufficient evidence rejected');
} else {
  const manifest = JSON.parse(await readFile(frozen, 'utf8'));
  assert.deepEqual(manifest.fingerprints, fingerprints);
  assert.deepEqual(manifest.schedule, schedule([...rows.values()]));
  const calibration = await readFile(join(resultsRoot, 'calibration', 'manifest.json'), 'utf8');
  const capture = await readFile(join(output, 'manifest.json'), 'utf8');
  const trialFiles = join(output, 'trials');
  await mkdir(trialFiles, { recursive: true });
  for (const row of rows.values()) verifyIntervention(row);
  const prompt = await readFile(join(directory, 'diagnosis.txt'), 'utf8');
  const site = await serveReplay(new Map([...rows].map(([id, row]) => [id, row.reports])));
  try {
    const parityPath = join(output, 'parity.json');
    if (!existsSync(parityPath)) await json(parityPath, await checkParity(site.origin, rows));
    for (let offset = 0; offset < manifest.schedule.length; offset += budget.parallel) {
      const block = manifest.schedule.slice(offset, offset + budget.parallel);
      await Promise.all(block.map(async trial => {
        const path = join(trialFiles, `${trial.caseId}-${trial.mode}`);
        const target = join(path, 'turn.json');
        if (existsSync(target)) return;
        await mkdir(path, { recursive: true });
        const result = await codexTurn({
          prompt, model: trial.model, effort: trial.effort, schema: join(directory, 'answer.schema.json'),
          servers: { study: { command: process.execPath, args: [join(directory, 'agent-tool.mjs'), site.origin, trial.caseId, trial.mode, path] } },
        });
        await json(target, { ...trial, ...result, promptBytes: Buffer.byteLength(prompt), schemaBytes: Buffer.byteLength(JSON.stringify(observeTool)) });
        console.log(`${trial.caseId} ${trial.mode} ${result.valid ? 'OK' : 'INCOMPLETE'} ${result.calls.length} calls ${Math.round(result.ms)} ms`);
      }));
    }
    const provenance = join(output, 'run.json');
    if (!existsSync(provenance)) await json(provenance, { freeze: hash(await readFile(frozen)), calibration: hash(calibration), capture: hash(capture), trials: manifest.schedule.length });
  } finally { await site.close(); }
}

async function checkParity(origin, cases) {
  const browser = await chromium.launch(chrome);
  const statistics = [];
  try {
    for (const [id, row] of cases) {
      const readers = new Map();
      try {
        for (const mode of modes.slice(1)) readers.set(mode, await openReplay(browser, origin, id, mode));
        for (const [index, window] of variants.entries()) {
          const sample = { id, window, bytes: Buffer.byteLength(JSON.stringify(row.reports[window])) };
          const order = [...readers.keys()];
          for (const mode of order.slice(index).concat(order.slice(0, index))) {
            const from = performance.now();
            const result = await readers.get(mode).observe(window);
            sample[mode] = performance.now() - from;
            assert.deepEqual(result.report, row.reports[window]);
          }
          statistics.push(sample);
        }
      } finally { await Promise.allSettled([...readers.values()].map(reader => reader.close())); }
    }
    return { browser: browser.version(), samples: statistics };
  } finally { await browser.close(); }
}
