import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import { checkGeometryCases } from '../scripts/ai-native/geometry-cases.mjs';
import { geometryProbes } from '../scripts/ai-native/geometry-probes.mjs';
import { baselineRecipe } from '../research/e5/compare.mjs';

// Synthetic unit fixtures only. Never record these as research evidence.
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'voxkera-geometry-cases-'));
const file = path.join(directory, 'cases.json');
function image(seed: number, level = 6) {
  const chunk = (kind: string, data: Buffer) => {
    const result = Buffer.alloc(data.length + 12);
    result.writeUInt32BE(data.length);
    result.write(kind, 4);
    data.copy(result, 8);
    result.writeUInt32BE(crc32(result.subarray(4, -4)), result.length - 4);
    return result;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(32); header.writeUInt32BE(32, 4);
  header[8] = 8; header[9] = 2;
  const pixels = Buffer.alloc(32 * 97);
  for (let y = 0; y < 32; y++) pixels.fill(seed, y * 97 + 1, y * 97 + 49);
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header),
    chunk('IDAT', deflateSync(pixels, { level })), chunk('IEND', Buffer.alloc(0))]);
}
function save(bytes: Buffer | string, ext = '.png') {
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const file = sha256 + ext;
  fs.writeFileSync(path.join(directory, file), bytes);
  return { file, sha256 };
}
function verify(...cases: unknown[]) {
  fs.writeFileSync(file, JSON.stringify({ registryVersion: 1, cases }));
  return checkGeometryCases(file);
}
const strict = () => spawnSync(process.execPath, ['scripts/ai-native/geometry-cases.mjs', file, '--require-ten'], { encoding: 'utf8' });
try {
  const inventory = checkGeometryCases();
  assert.equal(inventory.recorded + inventory.missing, 10);
  assert.equal(verify().missing, 10);
  assert.equal(strict().status, 1);
  const rows = Array.from({ length: 10 }, (_, i) => {
    const recipe = JSON.parse(fs.readFileSync('tests/fixtures/rune-sword.json', 'utf8'));
    recipe.parts[0].shapes[0].min[1] -= i;
    return { id: 'example-' + i, sourceId: 'ref-' + i, source: 'unit fixture ' + i, origin: 'independent-reference',
      authorId: 'fixture-author', reviewerId: 'fixture-reviewer', reviewerKind: 'human', partId: 'blade', view: 'front',
      cause: 'geometry', bestV1Attempt: 'fixture attempt', remainingMismatch: 'fixture contour', otherCausesRuledOut: 'fixture controls',
      candidate: i < 6 ? 'extruded-profile' : 'tapered-sweep', severity: 'major', reference: save(image(1 + i)),
      baseline: save(JSON.stringify(recipe), '.json'), capture: save(image(30 + i)) };
  });
  const complete = verify(...rows);
  assert.equal(complete.status, 'evidence-present');
  assert.equal(complete.counts['extruded-profile'].major, 6);
  assert.equal(strict().status, 0);
  const [first, second] = rows;
  assert.throws(() => verify(...rows, first), /0\.\.10/);
  for (const field of ['id', 'sourceId', 'source', 'reference', 'capture', 'baseline']) {
    assert.throws(() => verify(first, { ...second, [field]: first[field] }), /Duplicate/);
  }
  assert.throws(() => verify(first, { ...second, reference: save(image(1, 0)) }), /Duplicate image/);
  for (const change of [{ origin: 'synthetic' }, { synthetic: true }, { reviewerKind: 'agent' }, { reviewerId: first.authorId },
    { partId: 'absent' }, { view: 'arbitrary' }, { cause: 'lighting' }, { remainingMismatch: ' ' }, { otherCausesRuledOut: null },
    { candidate: 'paint' }, { severity: 'extreme' }, { reference: first.capture }, { baseline: save('{}', '.json') },
    { reference: { ...first.reference, file: '../' + first.reference.file } }, { capture: save(image(0)) },
    { reference: save(fs.readFileSync('tests/ai-native/geometry/references/horn.svg')) }]) {
    assert.throws(() => verify({ ...first, ...change }));
  }
  for (const name of ['tests/ai-native/evaluation/references/pilot-amber-courier.png', 'research/e5/results/handle-front.png']) {
    assert.throws(() => verify({ ...first, reference: save(fs.readFileSync(name)) }), /Excluded pilot or E5/);
  }
  const synthetic = baselineRecipe(geometryProbes.probes.find(probe => probe.id === 'horn'), 64);
  synthetic.id = 'renamed';
  assert.throws(() => verify({ ...first, partId: 'root', baseline: save(JSON.stringify(synthetic), '.json') }), /synthetic sweep/);
  const source = path.join(directory, first.reference.file);
  fs.appendFileSync(source, 'tampered');
  assert.throws(() => verify(first), /hash mismatch/);
  fs.unlinkSync(source);
  assert.throws(() => verify(first), /ENOENT/);
  if (process.platform !== 'win32') {
    fs.symlinkSync(path.join(directory, second.reference.file), source);
    assert.throws(() => verify(first), /regular evidence/);
  }
  assert.equal(strict().status, 2);
  console.log('PASS SPEC-21 evidence checks, duplicate and synthetic exclusions, incomplete and complete fixture registries');
} finally {
  fs.rmSync(directory, { recursive: true, force: true });
}
