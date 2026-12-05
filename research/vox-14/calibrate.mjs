import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { openCase, timed } from './browser.mjs';

export async function calibrate(origin, directory) {
  const state = await openCase(origin, true);
  const { direct, native } = state;
  const stages = { section: 'stages' };
  const evidence = { browser: state.browser.version(), workloads: [], overhead: [], profiles: [] };
  try {
    const orders = [['unique', 'shared', 'yield'], ['shared', 'yield', 'unique'], ['yield', 'unique', 'shared']];
    for (const [round, order] of orders.entries()) {
      for (const mode of order) {
        await (mode === 'yield' ? direct('yield_case', {}) : direct('run_case', { mode }));
        const report = await direct('read_case', stages);
        assert.equal(report.rendered, 16);
        assert.equal(report.templates, mode === 'shared' ? 1 : 16);
        assert.equal(report.eventDuringBuild, true);
        evidence.workloads.push({ round: round + 1, ...report, requestedMode: mode });
      }
    }
    for (const round of [1, 2, 3]) {
      const { result, profile } = await state.profile(direct, 'unique');
      const file = `reference-${round}.cpuprofile.gz`;
      assert.ok(result.inclusiveSamples.computeGreedyGeometry > 0);
      await writeFile(join(directory, file), gzipSync(JSON.stringify(profile)));
      evidence.profiles.push({ file, result, stages: await direct('read_case', stages) });
    }
    for (const section of ['summary', 'stages', 'cpu']) {
      const args = { section };
      const expected = await direct('read_case', args);
      assert.deepEqual(await native('read_case', args), expected);
      for (let pair = 0; pair < 30; pair++) {
        const row = { section, pair: pair + 1, bytes: Buffer.byteLength(JSON.stringify(expected)) };
        for (const kind of pair % 2 ? ['webmcp', 'js'] : ['js', 'webmcp']) {
          const sample = await timed(() => (kind === 'js' ? direct : native)('read_case', args));
          assert.deepEqual(sample.result, expected);
          row[kind] = sample.ms;
        }
        evidence.overhead.push(row);
      }
    }
    return evidence;
  } finally {
    await state.browser.close();
  }
}
