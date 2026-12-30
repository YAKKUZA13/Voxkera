import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { decodePng } from '../../../scripts/png-visual-gate.cjs';

const [exportsDir, stock, knight, variant = 'pommel'] = process.argv.slice(2);
const read = (root, file) => readFileSync(join(root, file));
const {
  [variant]: { report },
} = JSON.parse(read(exportsDir, 'verified.json'));
const [a, b] = [stock, knight].map((dir) => JSON.parse(read(dir, 'report.json')));
assert(a.ok && b.ok);
assert.equal(a.sha256, report.sourceSha256);
assert.equal(b.sha256, report.recipeSha256);
assert.deepEqual(a.evidence, b.evidence);
const { seed, damage, remaining, frames } = b.evidence;
assert.equal(seed, 42);
assert.deepEqual(
  damage.map((d) => [d.tick, d.sourceId, d.targetId]),
  [
    [26, 'player', 'mob_0001'],
    [54, 'mob_0001', 'player'],
  ],
);
assert(Object.values(remaining).every((n) => n === 0));
const hash = (png) => createHash('sha256').update(png).digest('hex');
const images = frames.map(({ name }) => {
  const original = read(stock, name + '.png'),
    edited = read(knight, name + '.png');
  const { pixels, width, height, channels } = decodePng(original);
  const after = decodePng(edited);
  assert.deepEqual([width, height, channels], [after.width, after.height, after.channels]);
  let changedRgbPixels = 0;
  for (let i = 0; i < pixels.length; i += channels) {
    if (
      pixels[i] !== after.pixels[i] ||
      pixels[i + 1] !== after.pixels[i + 1] ||
      pixels[i + 2] !== after.pixels[i + 2]
    )
      changedRgbPixels++;
  }
  return { name, changedRgbPixels, original: hash(original), edited: hash(edited) };
});
console.log(
  JSON.stringify({ original: a.sha256, edited: b.sha256, evidence: b.evidence, images }, null, 2),
);
