import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
const invoke = file => spawnSync(process.execPath, ['scripts/ai-native/cli.mjs', 'validate', file,
  '--type', 'character-v1', '--json'], { encoding: 'utf8', windowsHide: true, timeout: 10000 });
const valid = invoke('warden.json');
assert.equal(valid.status, 0, valid.stderr); assert.equal(valid.stderr, '');
assert.equal(JSON.parse(valid.stdout).stats.voxels, 353);
fs.writeFileSync('bad.json', '{"formatVersion":2}');
const invalid = invoke('bad.json');
assert.equal(invalid.status, 2); assert.equal(JSON.parse(invalid.stdout).ok, false);
assert.ok(JSON.parse(invalid.stdout).errors.some(error => error.code === 'InvalidStructure'));
const inspected = spawnSync(process.execPath, ['scripts/ai-native/cli.mjs', 'inspect', 'warden.json', '--json'], { encoding: 'utf8', windowsHide: true, timeout: 10000 });
assert.equal(inspected.status, 0, inspected.stderr); assert.equal(JSON.parse(inspected.stdout).inspection.partIds.length, 11);
const schema = spawnSync(process.execPath, ['scripts/ai-native/cli.mjs', 'schema', 'export', 'character-v1', '--json'], { encoding: 'utf8', windowsHide: true, timeout: 10000 });
assert.equal(schema.status, 0, schema.stderr); assert.equal(JSON.parse(schema.stdout).properties.kind.const, 'character');
console.log('PASS copied repository CLI against isolated tarballs: native Node ESM, no tsx/workspace sources, valid and invalid exits');
