// Separate from the character format. A complete file set still needs a provenance review.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { compileCharacterAssetText } from '@voxkera/voxel-core';
import gate from '../png-visual-gate.cjs';
import { geometryProbes } from './geometry-probes.mjs';
import { baselineRecipe } from '../../research/e5/compare.mjs';
import { MAX_INPUT_BYTES } from './cli.mjs';

const target = 10;
const registry = fileURLToPath(new URL('../../tests/geometry-cases.json', import.meta.url));
const sha256 = value => createHash('sha256').update(value).digest('hex');
const decode = bytes => new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
const id = value => typeof value === 'string' && /^[a-z][a-z0-9-]{0,63}$/.test(value);
const note = value => typeof value === 'string' && value.trim().length > 0 && value.length <= 2000;
const fields = (row, keys) => assert.ok(row && typeof row === 'object' && !Array.isArray(row)
  && Object.keys(row).length === keys.length && keys.every(key => Object.hasOwn(row, key)), 'Missing or unexpected registry fields');

function read(file, limit) {
  const stat = fs.lstatSync(file);
  assert.ok(stat.isFile() && stat.size > 0 && stat.size <= limit, 'Expected a bounded, regular evidence file');
  return fs.readFileSync(file);
}

function evidence(directory, link, extension) {
  fields(link, ['file', 'sha256']);
  assert.ok(typeof link.sha256 === 'string' && /^[a-f0-9]{64}$/.test(link.sha256)
    && link.file === link.sha256 + extension, 'Expected local hash-named evidence');
  const bytes = read(path.join(directory, link.file), extension === '.png' ? 16_000_000 : MAX_INPUT_BYTES);
  assert.ok(sha256(bytes) === link.sha256, 'Evidence hash mismatch');
  return bytes;
}

// Ignore file names, PNG compression/metadata and optional opaque alpha.
function imageKey(bytes) {
  const { width, height, channels, pixels } = gate.decodePng(bytes);
  const rgba = channels === 4 ? pixels : Buffer.alloc(width * height * 4, 255);
  if (channels === 3) for (let i = 0, j = 0; i < pixels.length; i += 3, j += 4) {
    rgba[j] = pixels[i]; rgba[j + 1] = pixels[i + 1]; rgba[j + 2] = pixels[i + 2];
  }
  assert.ok(rgba.some((value, i) => value !== rgba[i % 4]), 'Flat evidence image');
  return createHash('sha256').update(width + 'x' + height).update(rgba).digest('hex');
}

// Detect a renamed/recoloured technical baseline even inside another recipe.
const geometryKey = shapes => sha256(JSON.stringify(shapes.map(({ color, ...shape }) => JSON.stringify(shape)).sort()));
let cachedControls;
function excludedControls() {
  if (cachedControls) return cachedControls;
  const images = new Set(), shapes = new Set();
  const manifest = new URL('../../research/e5/results/render-manifest.json', import.meta.url);
  const captures = JSON.parse(fs.readFileSync(manifest, 'utf8')).captures;
  const hashes = new Set(captures.map(item => item.sha256));
  for (const { file } of captures) {
    const url = new URL(file, manifest);
    if (fs.existsSync(url)) images.add(imageKey(fs.readFileSync(url)));
  }
  const pilot = new URL('../../tests/ai-native/evaluation/pilot-dataset.json', import.meta.url);
  for (const { reference } of JSON.parse(fs.readFileSync(pilot, 'utf8')).references) {
    images.add(imageKey(fs.readFileSync(new URL(reference.path, pilot))));
  }
  for (const probe of geometryProbes.probes) {
    if (probe.candidate !== 'tapered-sweep') continue;
    for (const count of [probe.knots.length, 16, 32, 64]) shapes.add(geometryKey(baselineRecipe(probe, count).parts[0].shapes));
  }
  cachedControls = { images, shapes, hashes };
  return cachedControls;
}

export function checkGeometryCases(file = registry) {
  const bytes = read(file, MAX_INPUT_BYTES);
  const data = JSON.parse(decode(bytes));
  fields(data, ['registryVersion', 'cases']);
  assert.ok(data.registryVersion === 1 && Array.isArray(data.cases) && data.cases.length <= target, 'Expected a v1 registry with 0..10 cases');
  const controls = data.cases.length && excludedControls();
  const seen = new Set();
  function unique(type, value) {
    const key = type + ':' + value;
    assert.ok(!seen.has(key), 'Duplicate ' + type);
    seen.add(key);
  }
  const counts = {
    'tapered-sweep': { minor: 0, major: 0, blocking: 0 },
    'extruded-profile': { minor: 0, major: 0, blocking: 0 },
  };
  for (const [index, row] of data.cases.entries()) {
    try {
      fields(row, ['id', 'origin', 'sourceId', 'source', 'authorId', 'reviewerId', 'reviewerKind', 'partId', 'view',
        'cause', 'bestV1Attempt', 'remainingMismatch', 'otherCausesRuledOut', 'candidate', 'severity', 'reference', 'baseline', 'capture']);
      assert.ok(id(row.id) && id(row.sourceId) && row.origin === 'independent-reference' && note(row.source), 'Expected an independent source');
      unique('case', row.id);
      unique('sourceId', row.sourceId);
      unique('source locator', row.source.trim());
      assert.ok(row.reviewerKind === 'human' && id(row.authorId) && id(row.reviewerId) && row.authorId !== row.reviewerId, 'Independent human review required');
      assert.ok(row.cause === 'geometry' && [row.bestV1Attempt, row.remainingMismatch, row.otherCausesRuledOut].every(note), 'Document the best v1 attempt, geometry gap and alternative causes');
      assert.ok(['front', 'side', 'back', 'three-quarter'].includes(row.view), 'Expected a named review view');
      assert.ok(typeof row.candidate === 'string' && Object.hasOwn(counts, row.candidate)
        && typeof row.severity === 'string' && Object.hasOwn(counts[row.candidate], row.severity), 'Invalid candidate or severity');
      for (const link of [row.reference, row.capture]) {
        const key = imageKey(evidence(path.dirname(file), link, '.png'));
        assert.ok(!controls.images.has(key) && !controls.hashes.has(link.sha256), 'Excluded pilot or E5 image');
        unique('image', key);
      }
      const result = compileCharacterAssetText(decode(evidence(path.dirname(file), row.baseline, '.json')));
      assert.ok(result.ok, 'Baseline must compile as strict Character v1');
      const { recipe } = result.asset;
      const part = recipe.parts.find(part => part.id === row.partId);
      assert.ok(part?.shapes.length, 'Missing baseline geometry for partId');
      const keys = recipe.parts.map(part => geometryKey(part.shapes));
      assert.ok(!keys.some(key => controls.shapes.has(key)), 'Excluded synthetic sweep baseline');
      unique('baseline geometry', keys.sort().join(','));
      counts[row.candidate][row.severity]++;
    } catch (error) {
      throw new Error('cases[' + index + ']: ' + error.message, { cause: error });
    }
  }
  const recorded = data.cases.length;
  return { registrySha256: sha256(bytes), target, recorded, missing: target - recorded, counts,
    status: recorded === target ? 'evidence-present' : 'incomplete',
    notice: 'Human provenance, independence, best v1 effort and visual conclusions require manual verification.' };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const usage = 'node scripts/ai-native/geometry-cases.mjs [registry.json] [--require-ten]';
  try {
    const { positionals, values } = parseArgs({ allowPositionals: true, options: {
      'require-ten': { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
    } });
    if (values.help) console.log(usage);
    else {
      if (positionals.length > 1) throw new Error(usage);
      const report = checkGeometryCases(positionals[0]);
      console.log(JSON.stringify(report, null, 2));
      if (values['require-ten'] && report.missing) process.exitCode = 1;
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
  }
}
