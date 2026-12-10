import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const dir = process.argv[2] ?? 'research/h33/results';
const trials = readFileSync(join(dir, 'trials.ndjson'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
const env = JSON.parse(readFileSync(join(dir, 'environment.json'), 'utf8'));
const summary = JSON.parse(readFileSync(join(dir, 'summary.json'), 'utf8'));
assert.equal(trials.length, env.blocks * env.network.length * Object.keys(env.routes).length * env.controls.length);
const median = values => values.slice().sort((a, b) => a - b)[Math.floor(values.length / 2)];
const evidence = [];
for (const latency of env.network) {
  for (const [route, actions] of Object.entries(env.routes)) {
    const filter = policy => trials.filter(row => row.latency === latency && row.name === route && row.policy === policy);
    for (const [baseline, candidate] of [['actual', 'lazy'], ['actual', 'eager'], ['lazy', 'ring'], ['lazy', 'predictive']]) {
      const base = filter(baseline), next = filter(candidate);
      assert.equal(base.length, env.blocks);
      assert.equal(next.length, env.blocks);
      const pairs = base.map(a => {
        const b = next.find(row => row.block === a.block);
        assert.ok(b);
        assert.equal(a.diversity, b.diversity);
        assert.equal(a.actorsPerZone, b.actorsPerZone);
        assert.equal(a.transitions.length, actions.length);
        assert.deepEqual(a.transitions.map(item => [item.hash, item.readyActors]),
          b.transitions.map(item => [item.hash, item.readyActors]));
        const compared = Object.fromEntries(['first', 'zoneReadyP95', 'last', 'bytes', 'frameP95', 'peakGeometry']
          .map(key => [key, b.metrics[key] / a.metrics[key] - 1]));
        return { block: a.block, ...compared, wastedFraction: b.metrics.wasted / b.metrics.bytes };
      });
      evidence.push({
        latency, route, baseline, candidate,
        medians: Object.fromEntries(Object.keys(pairs[0]).filter(key => key !== 'block')
          .map(key => [key, median(pairs.map(pair => pair[key]))])),
        readinessWins: pairs.filter(pair => pair.zoneReadyP95 <= -.2).length,
        memoryWins: pairs.filter(pair => pair.peakGeometry <= -.25).length,
        predictionWins: pairs.filter(pair => pair.zoneReadyP95 <= -.15 && pair.wastedFraction <= .2).length,
        pairs,
      });
    }
  }
}
writeFileSync(join(dir, 'comparison.json'), JSON.stringify(evidence, null, 2));
for (const row of evidence.filter(row => row.latency === 60)) {
  const { baseline, candidate, route } = row;
  const arms = [baseline, candidate].map(policy => {
    const metrics = summary['60'][route][policy];
    return [policy, metrics.first.toFixed(1), metrics.zoneReadyP95.toFixed(1), metrics.bytes, metrics.peakGeometry];
  });
  console.log(route, ...arms, 'wins', row.readinessWins, row.memoryWins, row.predictionWins,
    'waste %', Math.round(100 * row.medians.wastedFraction));
}
