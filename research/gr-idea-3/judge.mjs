import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const median = values => values.toSorted((a,b) => a-b)[Math.floor(values.length/2)];
const p95 = values => values.toSorted((a,b) => a-b)[Math.ceil(values.length*.95)-1];

export function judge(path, reference) {
  const [header,...rows] = readFileSync(path,'utf8').trim().split('\n').map(JSON.parse);
  assert.equal(header.inputHash, reference.inputHash);
  assert.equal(rows.length, 84);
  const blocks = [Array(7).fill(0), Array(7).fill(0)];
  const regressions = [];
  let i = 0;
  for (const [label, expected] of Object.entries(reference.geometry)) {
    const samples = [[],[]];
    for (let block = 0; block < 7; block++) {
      for (let order = 0; order < 2; order++) {
        const arm = (order + block) % 2;
        const row = rows[i++];
        assert.deepEqual([row.label,row.block,row.arm,row.hash,row.oracle], [label,block,arm,expected,expected]);
        assert.ok(row.times.length === 6 && row.times.every(t => Number.isFinite(t) && t > 0));
        assert.ok(Number.isSafeInteger(row.rss) && row.rss > 0);
        assert.ok(Number.isSafeInteger(row.allocations) && row.allocations >= 0);
        samples[arm].push(...row.times);
        blocks[arm][block] += median(row.times);
      }
    }
    if (median(samples[1]) > median(samples[0])*1.10) regressions.push(label);
  }
  assert.equal(i, rows.length);
  const arms = [0,1].map(arm => {
    const data = rows.filter(r => r.arm === arm);
    return { p95: p95(data.flatMap(r => r.times)), rss: Math.max(...data.map(r => r.rss)),
      allocations: data.reduce((sum,r) => sum+r.allocations,0)/7 };
  });
  const gains = blocks[0].map((t,j) => 1-blocks[1][j]/t);
  const gain = median(gains);
  const noise = Math.max(.03, 2 * median(gains.map(g => Math.abs(g-gain))));
  if (gain <= noise || gains.filter(g => g > 0).length < 6) regressions.push('noise');
  if (arms[1].p95 > arms[0].p95*1.05) regressions.push('p95');
  if (arms[1].rss > arms[0].rss*1.10) regressions.push('rss');
  if (arms[1].allocations > arms[0].allocations+12) regressions.push('typed arrays');
  return { arms, gains, gain, noise, regressions, pass: !regressions.length };
}
