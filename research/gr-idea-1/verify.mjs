import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const { rows, hashes, summary } = JSON.parse(readFileSync(new URL('results.json', import.meta.url)));
assert.equal(new Set(hashes).size, 16);
assert.equal(rows.length, 64);
assert.equal(new Set(rows.map(r => r.digest)).size, 1);
for (const [i,r] of rows.entries()) {
  assert.equal(r.pair, Math.floor(i / 2) - 2);
  assert.equal(r.pooled, Boolean((r.pair & 1) ^ (i % 2)));
  assert.equal(r.mesh.length, 16);
  assert.ok(r.delays.length && r.samples && r.peak > 0);
  assert.equal(r.detached, 0);
  assert.equal(r.inputCopies, 0);
  assert.equal(r.transfers, 304);
  assert.equal(r.output, rows[0].output);
  assert.ok(r.retained <= 512 * 1024);
  if (r.pooled) assert.equal(r.hits + r.misses, 576);
}
for (const arm of summary) {
  const warm = rows.filter(r => r.pooled === arm.pooled && r.pair >= 0);
  assert.equal(warm.length, 30);
  for (const key of ['mesh', 'input']) {
    const values = warm.flatMap(r => key === 'input' ? r.delays : r.mesh).sort((a,b) => a-b);
    assert.equal(arm[key], values[Math.ceil(.95 * values.length) - 1]);
  }
  assert.equal(arm.peak, Math.max(...warm.map(r => r.peak)));
  assert.equal(arm.bytes, warm.reduce((sum,r) => sum + r.ids + r.grid + r.scratch, 0) / warm.length);
}
const [a,b] = summary;
const failed = Object.entries({ bytes: .5, mesh: .85, input: 1.05, peak: 1.1 })
  .filter(([key,limit]) => b[key] > a[key] * limit).map(([key]) => key);
console.log('Verified 30 pairs and two startup pairs. Failed criteria:', failed);
