import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';

const file = name => new URL('./dist/' + name, import.meta.url);
const sha256 = value => createHash('sha256').update(value).digest('hex');
const manifest = JSON.parse(await readFile(file('build.json'), 'utf8'));
const variant = 'bounded-notes';
const input = manifest.variants[variant].file;
const stock = await readFile(file(input), 'utf8');
assert.equal(sha256(stock), manifest.files[input].sha256);
const header = /function marker\(id\s*\) \{\r?\n/gu;
assert.equal([...stock.matchAll(header)].length, 1, 'H07 marker changed');
const bounded = stock.replace(header, start => start + [
  "  id = id < 0",
  "    ? '-' + String((-id) % 64).padStart(String(id).length - 1, '0')",
  "    : String(id % 64).padStart(String(id).length, '0');",
  '',
].join('\n'));
manifest.variants[variant] = { file: input, sha256: sha256(bounded), preservesWidth: true };
manifest.sources['match-notes.mjs'] = sha256(await readFile(new URL(import.meta.url)));
await writeFile(file('variants/bounded-notes.js'), bounded);
await writeFile(file('build.json'), JSON.stringify(manifest, null, 2) + '\n');
console.log('H15 bounded notes retain the sign, width and parity of H07 IDs.');
