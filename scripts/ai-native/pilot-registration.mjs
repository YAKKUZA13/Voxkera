import fs from 'node:fs';
import path from 'node:path';
import {parseArgs} from 'node:util';
import {root} from '../lib.mjs';
import {verifyPilotReferences} from './pilot-cli.mjs';
import {
  buildPilotPlan, pilotReadinessReport, sha256, validatePilotProtocol, verifyPilotPlan,
} from './pilot-core.mjs';

const registry = path.join(root, 'tests/ai-native/evaluation');
const phases = ['portable', 'tools'];
const usage = [
  'template --out <new-directory>',
  'register --review <review.json> --model <name> --model-version <exact-version> --out <new-directory>',
  'verify --registration <registration.json> --hash <recorded-registration-sha256>',
];
const instructions = `SPEC-22 independent inventory, before generation
Inspect each PNG named <caseId>.png. Enter 3 to 10 distinct must-have visual
features in its empty features array in review.json. Use only visible evidence.
Exclude hidden sides, prompts, agent drafts and generated outputs. Keep all
caseId and referenceSha256 values unchanged. Use a stable reviewerId and set
reviewerKind to "human". Set independent, beforeGeneration and noOutputsSeen
to true only if each statement is true. Return the completed JSON privately.
Leave the form unsigned if you cannot make these attestations.
`;

function check(condition, message) {
  if (!condition) throw new Error(message);
}

function read(file, max = 256_000) {
  const absolute = fs.realpathSync(path.resolve(root, file));
  check(absolute.startsWith(root + path.sep) && fs.statSync(absolute).isFile(), 'Use a regular workspace file');
  const fd = fs.openSync(absolute, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    check(size <= max, 'Input byte ceiling exceeded');
    const bytes = Buffer.alloc(size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const count = fs.readSync(fd, bytes, offset, bytes.length - offset);
      if (!count) break;
      offset += count;
    }
    check(offset === size, 'Input size changed during read');
    return bytes.subarray(0, size);
  } finally {
    fs.closeSync(fd);
  }
}

const decode = bytes => new TextDecoder('utf-8', {fatal: true}).decode(bytes);
const encode = value => Buffer.from(JSON.stringify(value, null, 2) + '\n');

function parseReview(bytes) {
  const source = decode(bytes);
  const review = JSON.parse(source);
  // JSON.parse silently keeps the last value for repeated attestations. Scan
  // the validated JSON, consuming whole strings so braces in features are inert.
  const objects = [];
  for (const [token, key] of source.matchAll(/[{}]|("(?:[^"\\]|\\.)*")(\s*:)?/gu)) {
    if (token === '{') objects.push(new Set());
    else if (token === '}') objects.pop();
    else if (token.endsWith(':')) {
      const name = JSON.parse(key);
      check(!objects.at(-1).has(name), 'Duplicate review field');
      objects.at(-1).add(name);
    }
  }
  return review;
}

function newDirectory(value) {
  const directory = path.resolve(root, value);
  check(directory.startsWith(path.join(root, 'artifacts/ai-native') + path.sep), 'Use a new directory under artifacts/ai-native');
  let parent = root;
  for (const part of path.relative(root, path.dirname(directory)).split(path.sep)) {
    parent = path.join(parent, part);
    if (!fs.existsSync(parent)) fs.mkdirSync(parent);
    check(fs.lstatSync(parent).isDirectory(), 'Output parent must be a directory without symlinks');
  }
  fs.mkdirSync(directory, {mode: 0o700});
  return directory;
}

function write(dir, name, bytes) {
  fs.writeFileSync(path.join(dir, name), bytes, {flag: 'wx'});
}

function loadDrafts() {
  const datasetBytes = read(path.join(registry, 'pilot-dataset.json'));
  const protocolBytes = read(path.join(registry, 'protocol-draft.json'));
  const dataset = JSON.parse(decode(datasetBytes));
  const protocol = validatePilotProtocol(JSON.parse(decode(protocolBytes)));
  check(dataset.references.every(ref => ref.inventory.origin === 'agent-draft') &&
    protocol.model.name === null && protocol.model.version === null, 'Start with unregistered pilot drafts');
  const skill = decode(read(path.join(root, 'skills/voxkera-assets/PORTABLE_PROMPT.md'), 200_000));
  return {dataset, protocol, skill, datasetSha256: sha256(datasetBytes), protocolSha256: sha256(protocolBytes)};
}

function fields(value, names) {
  check(value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === names.length && names.every(name => Object.hasOwn(value, name)),
    'Expected exactly these fields: ' + names.join(', '));
}

function validText(value, limit) {
  return typeof value === 'string' && value.length <= limit && value.trim() === value &&
    /[\p{L}\p{N}]/u.test(value) && !/[\p{Cc}\p{Cf}]/u.test(value);
}

const normalize = feature => feature.normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ').trim();

function freezeInventories(dataset, review) {
  fields(review, ['version', 'reviewerId', 'reviewerKind', 'independent', 'beforeGeneration', 'noOutputsSeen', 'references']);
  check(review.version === 1 && review.reviewerKind === 'human' && validText(review.reviewerId, 80) &&
    review.independent === true && review.beforeGeneration === true && review.noOutputsSeen === true,
    'An identified independent human must attest before generation without seeing outputs');
  check(Array.isArray(review.references) && review.references.length === dataset.references.length, 'Require all 12 references');
  const indexed = new Map();
  for (const row of review.references) {
    fields(row, ['caseId', 'referenceSha256', 'features']);
    check(!indexed.has(row.caseId), 'Duplicate reference ID');
    indexed.set(row.caseId, row);
  }
  for (const ref of dataset.references) {
    const row = indexed.get(ref.id);
    check(row?.referenceSha256 === ref.reference.sha256, 'Missing or mismatched reference: ' + ref.id);
    const {features} = row;
    check(Array.isArray(features) && features.length >= 3 && features.length <= 10 &&
      features.every(feature => validText(feature, 240)), 'Require 3–10 visible features: ' + ref.id);
    const unique = new Set(features.map(normalize));
    check(unique.size === features.length, 'Duplicate feature: ' + ref.id);
    const draft = ref.inventory.features;
    check(unique.size !== draft.length || !draft.every(feature => unique.has(normalize(feature))),
      'Agent draft cannot be relabelled as an independent inventory: ' + ref.id);
    ref.inventory = {origin: 'human-frozen', reviewerId: review.reviewerId, features};
  }
}

function buildPlans({dataset, protocol, skill}) {
  verifyPilotReferences(dataset);
  const plans = {}, summaries = {};
  for (const phase of phases) {
    const plan = buildPilotPlan(dataset, protocol, skill, phase);
    const status = pilotReadinessReport(plan);
    plans[phase] = plan;
    summaries[phase] = {
      file: plan.ready ? phase + '-private-plan.json' : null, planHash: plan.planHash, ready: plan.ready,
      status: status.status, blockers: status.blockers,
      registeredTrials: status.registeredTrials, receivedTrials: status.receivedTrials,
      missingRuns: status.missingRuns.length, needsTwoHumanReviews: status.needsTwoHumanReviews.length,
      qualityGain: status.qualityGain, effortReduction: status.effortReduction,
    };
  }
  return {plans, summaries};
}

function template(out) {
  const drafts = loadDrafts();
  const {summaries} = buildPlans(drafts);
  const review = {
    version: 1, reviewerId: null, reviewerKind: null,
    independent: false, beforeGeneration: false, noOutputsSeen: false,
    references: drafts.dataset.references.map(ref => ({
      caseId: ref.id, referenceSha256: ref.reference.sha256, features: [],
    })),
  };
  const dir = newDirectory(out);
  for (const ref of drafts.dataset.references) {
    const png = read(path.join(registry, ref.reference.path), 1_000_000);
    check(sha256(png) === ref.reference.sha256, 'Reference changed during preparation');
    write(dir, ref.id + '.png', png);
  }
  write(dir, 'LICENSE.txt', read(path.join(root, 'LICENSE')));
  write(dir, 'README.txt', instructions);
  write(dir, 'review.json', encode(review));
  return {out: dir, targetGame: 'PathOfBydlo', phases: summaries};
}

function registration(reviewBytes, model) {
  fields(model, ['name', 'version']);
  for (const value of Object.values(model)) {
    check(validText(value, 120) && !/^(unknown|unspecified|unversioned|n\/a|none|null|tbd|default|current|latest)$/i.test(value) &&
      !/[-:@/]latest$/i.test(value), 'Supply an exact model name and version');
  }
  const drafts = loadDrafts();
  freezeInventories(drafts.dataset, parseReview(reviewBytes));
  drafts.protocol.model = model;
  const {plans, summaries} = buildPlans(drafts);
  check(phases.every(phase => plans[phase].ready), 'Registration incomplete');
  const manifest = {
    registrationVersion: 1, targetGame: 'PathOfBydlo', model,
    datasetDraftSha256: drafts.datasetSha256, protocolDraftSha256: drafts.protocolSha256,
    registrationToolSha256: sha256(fs.readFileSync(new URL(import.meta.url))),
    harnessSha256: plans.portable.harnessSha256, skillSha256: plans.portable.skillSha256,
    reviewSha256: sha256(reviewBytes), phases: summaries,
    remainingChecks: [
      'Independently confirm reviewer identity, timing and the provider model revision.',
      'Audit the isolated baseline and matched capture setup before running trials.',
      'Collect A/B and separate C evidence, two blind human reviews per sample and adjudicate disagreements.',
    ],
  };
  return {manifest, plans};
}

function register(values) {
  const reviewBytes = read(values.review);
  const {manifest, plans} = registration(reviewBytes, {name: values.model, version: values['model-version']});
  const dir = newDirectory(values.out);
  write(dir, 'review.json', reviewBytes);
  for (const phase of phases) write(dir, manifest.phases[phase].file, encode(plans[phase]));
  const bytes = encode(manifest);
  write(dir, 'registration.json', bytes);
  return {out: dir, registrationSha256: sha256(bytes), ...manifest};
}

function verify(values) {
  const bytes = read(values.registration);
  check(sha256(bytes) === values.hash, 'Registration hash mismatch');
  const dir = path.dirname(path.resolve(root, values.registration));
  const {manifest} = registration(read(path.join(dir, 'review.json')), JSON.parse(decode(bytes)).model);
  check(bytes.equals(encode(manifest)), 'Registration inputs or tool revision changed');
  for (const phase of phases) {
    const expected = manifest.phases[phase];
    const plan = verifyPilotPlan(JSON.parse(decode(read(path.join(dir, expected.file), 16_000_000))));
    check(plan.planHash === expected.planHash, 'Plan differs from registration: ' + phase);
  }
  return {verified: true, registrationSha256: values.hash, ...manifest};
}

function run(args) {
  const {positionals, values, tokens} = parseArgs({
    args, allowPositionals: true, tokens: true,
    options: {
      out: {type: 'string'}, review: {type: 'string'}, model: {type: 'string'}, 'model-version': {type: 'string'},
      registration: {type: 'string'}, hash: {type: 'string'}, help: {type: 'boolean', short: 'h'},
    },
  });
  if (values.help) return {commands: usage, network: 'none'};
  const command = positionals[0];
  const required = new Map([['template', ['out']], ['register', ['review', 'model', 'model-version', 'out']],
    ['verify', ['registration', 'hash']]]).get(command);
  check(positionals.length === 1 && required && required.every(key => values[key]) &&
    tokens.filter(token => token.kind === 'option').length === required.length, usage.join('\n'));
  if (command === 'template') return template(values.out);
  return command === 'register' ? register(values) : verify(values);
}

try {
  process.stdout.write(JSON.stringify({ok: true, ...run(process.argv.slice(2))}) + '\n');
} catch (error) {
  process.stdout.write(JSON.stringify({ok: false, code: error.code ?? 'PilotRegistrationError', message: error.message}) + '\n');
  process.exitCode = 2;
}
