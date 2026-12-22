import { readFileSync, writeFileSync } from 'node:fs';
import assert from 'node:assert/strict';

const { before, after } = JSON.parse(process.argv[2]);
const file = 'packages/voxel-core/src/voxel-greedy.ts';
const original = readFileSync(file, 'utf8');
assert.ok(before && typeof after === 'string' && before !== after);
assert.equal(original.split(before).length, 2, 'Expected exactly one edit site');
writeFileSync(file, original.replace(before, () => after));
