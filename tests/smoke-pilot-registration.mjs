import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {root} from '../scripts/lib.mjs';
import {pilotCommand} from '../scripts/ai-native/pilot-cli.mjs';
import {sha256, verifyPilotPlan} from '../scripts/ai-native/pilot-core.mjs';

const base = path.join(root, 'artifacts/ai-native');
fs.mkdirSync(base, {recursive: true});
const tmp = fs.mkdtempSync(path.join(base, 'pilot-registration-test-'));
const file = name => path.join(tmp, name);
const read = name => JSON.parse(fs.readFileSync(name, 'utf8'));
const registry = path.join(root, 'tests/ai-native/evaluation');
const draft = read(path.join(registry, 'pilot-dataset.json'));
const proof = read(path.join(root, 'docs/ai-native/evidence/pilot-preparation.json'));

function cli(args, expectedCode = 0) {
  const result = spawnSync(process.execPath, ['scripts/ai-native/pilot-registration.mjs', ...args], {cwd: root, encoding: 'utf8'});
  assert.equal(result.status, expectedCode, result.stderr || result.stdout);
  const report = JSON.parse(result.stdout);
  assert.equal(report.ok, expectedCode === 0);
  return report;
}

try {
  const template = cli(['template', '--out', file('packet')]);
  assert.equal(template.phases.portable.status, 'registration-incomplete');
  assert.equal(template.phases.portable.planHash, proof.portablePlanHash);
  assert.equal(template.phases.tools.planHash, proof.toolsPlanHash);
  assert.equal(template.phases.tools.blockers.length, 2);
  const review = read(file('packet/review.json'));
  assert.equal(review.reviewerId, null);
  assert.equal(review.references.length, 12);
  for (const ref of draft.references) {
    const row = review.references.find(row => row.caseId === ref.id);
    assert.deepEqual(row, {caseId: ref.id, referenceSha256: ref.reference.sha256, features: []});
    assert.equal(sha256(fs.readFileSync(file('packet/' + ref.id + '.png'))), ref.reference.sha256);
    assert.ok(!JSON.stringify(review).includes(ref.inventory.features[0]));
  }
  cli(['template', '--out', file('packet')], 2);
  cli(['template', '--out', 'tests/ai-native/evaluation'], 2);

  // Entirely synthetic inputs. No provider call, genuine inventory or rating.
  const modelArgs = ['--model', 'synthetic-test-only', '--model-version', 'fixture-1'];
  const register = ['register', '--review', file('input.json'), '--out', file('registered')];
  function reject(change, message, model = modelArgs) {
    const copy = structuredClone(review);
    change(copy);
    fs.writeFileSync(file('input.json'), JSON.stringify(copy));
    assert.match(cli([...register, ...model], 2).message, message);
    assert.ok(!fs.existsSync(file('registered')));
  }
  reject(() => {}, /attest/);
  Object.assign(review, {
    reviewerId: 'synthetic-fixture-only', reviewerKind: 'human',
    independent: true, beforeGeneration: true, noOutputsSeen: true,
  });
  reject(() => {}, /3–10/);
  for (const row of review.references) {
    row.features = [1, 2, 3].map(n => 'Synthetic fixture ' + row.caseId + ' ' + n);
  }
  review.references[0].features.push('Synthetic {text} with "quotes": #4');
  review.references.reverse();
  fs.writeFileSync(file('input.json'), '{"indep\\u0065ndent":false,' + JSON.stringify(review).slice(1));
  assert.match(cli([...register, ...modelArgs], 2).message, /Duplicate review field/);
  for (const key of ['independent', 'beforeGeneration', 'noOutputsSeen']) {
    reject(value => {value[key] = false;}, /attest/);
    reject(value => {delete value[key];}, /fields/);
  }
  reject(value => {value.independent = 'true';}, /attest/);
  reject(value => {value.reviewerId = ' ';}, /attest/);
  reject(value => {value.reviewerKind = 'agent';}, /attest/);
  reject(value => {value.references.pop();}, /12 references/);
  reject(value => {value.references[0].referenceSha256 = value.references[1].referenceSha256;}, /mismatched/);
  reject(value => {value.references[0].caseId = 'unknown';}, /mismatched/);
  reject(value => {value.references[0] = value.references[1];}, /Duplicate reference/);
  reject(value => {value.references[0].features.pop();}, /3–10/);
  reject(value => {value.references[0].features = Array.from({length: 11}, (_, i) => 'fixture ' + i);}, /3–10/);
  reject(value => {value.references[0].features[0] = ' ';}, /3–10/);
  reject(value => {value.references[0].features[0] = 'X'.repeat(241);}, /3–10/);
  reject(value => {value.references[0].features.push(value.references[0].features[0].toUpperCase());}, /Duplicate feature/);
  reject(value => {value.references[0].origin = 'human-frozen';}, /fields/);
  reject(value => {
    const row = value.references[0];
    row.features = draft.references.find(ref => ref.id === row.caseId).inventory.features.map(s => s.toUpperCase()).reverse();
  }, /Agent draft/);
  reject(() => {}, /model-version/, modelArgs.slice(0, 2));
  for (const alias of [' ', 'latest', 'unknown']) reject(() => {}, /exact model/, [...modelArgs.slice(0, 3), alias]);

  const result = cli([...register, ...modelArgs]);
  assert.equal(result.targetGame, 'PathOfBydlo');
  assert.equal(result.reviewSha256, sha256(fs.readFileSync(file('input.json'))));
  assert.equal(result.registrationSha256, sha256(fs.readFileSync(file('registered/registration.json'))));
  assert.equal(result.datasetDraftSha256, proof.registrySha256);
  assert.equal(result.protocolDraftSha256, proof.protocolSha256);
  assert.equal(result.harnessSha256, proof.harnessSha256);
  assert.ok(result.remainingChecks.length);
  const verify = ['verify', '--registration', file('registered/registration.json'), '--hash', result.registrationSha256];
  assert.equal(cli(verify).verified, true);
  assert.match(cli([...verify.slice(0, -1), '0'.repeat(64)], 2).message, /Registration hash/);
  cli([...register, ...modelArgs], 2);
  const repeated = cli([...register.slice(0, -1), file('repeat'), ...modelArgs]);
  assert.equal(result.registrationSha256, repeated.registrationSha256);
  const alternative = cli([...register.slice(0, -1), file('alternative'), ...modelArgs.slice(0, -1), 'fixture-2']);
  assert.notEqual(result.registrationSha256, alternative.registrationSha256);
  for (const [phase, count] of [['portable', 72], ['tools', 36]]) {
    const summary = result.phases[phase];
    assert.equal(summary.ready, true);
    assert.equal(summary.status, 'evidence-incomplete');
    assert.equal(summary.registeredTrials, count);
    assert.equal(summary.receivedTrials, 0);
    assert.equal(summary.missingRuns, count);
    assert.equal(summary.needsTwoHumanReviews, count);
    assert.equal(summary.qualityGain, null);
    assert.equal(summary.effortReduction, null);
    const name = file('registered/' + summary.file);
    const plan = verifyPilotPlan(read(name));
    assert.equal(plan.phase, phase);
    assert.deepEqual(plan.protocol.model, {name: modelArgs[1], version: modelArgs[3]});
    assert.equal(plan.planHash, summary.planHash);
    assert.notEqual(plan.planHash, template.phases[phase].planHash);
    assert.notEqual(plan.planHash, alternative.phases[phase].planHash);
    for (const ref of plan.dataset.references) {
      const row = review.references.find(row => row.caseId === ref.id);
      assert.deepEqual(ref.inventory, {origin: 'human-frozen', reviewerId: review.reviewerId, features: row.features});
    }
    const status = await pilotCommand(['status', '--plan', name]);
    assert.equal(status.status, 'evidence-incomplete');
    assert.equal(status.missingRuns.length, count);
    if (phase === 'portable') {
      const task = plan.tasks.find(task => plan.dataset.references.find(ref => ref.id === task.caseId).expected === 'supported');
      const output = 'Synthetic failed response for packaging test only';
      const row = {
        sampleId: task.sampleId, planHash: plan.planHash, model: plan.protocol.model, requestSha256: task.requestSha256,
        outputSha256: sha256(output), status: 'failed', captures: [], limitations: ['Synthetic test only'],
        usage: {source: 'unmeasured', seconds: null, inputTokens: null, outputTokens: null, costUSD: null},
        measurements: {firstPassValid: null, corrections: null, repairSeconds: null, editCyclesCompleted: null, unknownFields: null},
        checks: {structural: 'notRun', compile: 'notRun', rig: 'notEvaluated', provenance: 'external-claim'},
      };
      fs.writeFileSync(file(row.outputSha256 + '.txt'), output);
      fs.writeFileSync(file('records.json'), JSON.stringify([row]));
      const blind = await pilotCommand(['blind', '--plan', name, '--records', file('records.json'), '--out', file('blind')]);
      assert.equal(blind.samples, 1);
      const forms = read(file('blind/review-forms.json'));
      assert.ok(!JSON.stringify(forms).includes(review.reviewerId));
      assert.deepEqual(forms.samples[0].mustHave.map(item => item.feature), review.references.find(ref => ref.caseId === task.caseId).features);
    }
    plan.tasks[0].prompt += 'changed';
    fs.writeFileSync(name, JSON.stringify(plan));
    assert.match(cli(verify, 2).message, /Plan changed/);
    fs.copyFileSync(file('alternative/' + summary.file), name);
    assert.match(cli(verify, 2).message, /differs from registration/);
    fs.copyFileSync(file('repeat/' + summary.file), name);
  }
  fs.appendFileSync(file('registered/review.json'), ' ');
  assert.match(cli(verify, 2).message, /inputs or tool revision/);
  assert.equal(sha256(fs.readFileSync(path.join(registry, 'pilot-dataset.json'))), proof.registrySha256);
  assert.equal(sha256(fs.readFileSync(path.join(registry, 'protocol-draft.json'))), proof.protocolSha256);
  console.log('PASS pilot registration: blank packet, rejection gates, replay, source hashes, status and blind. Synthetic tests only.');
} finally {
  fs.rmSync(tmp, {recursive: true, force: true});
}
