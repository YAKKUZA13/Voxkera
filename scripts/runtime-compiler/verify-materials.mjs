// Verify the incremental RC-02 claim separately from the strict original-image gate.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { decodePng } from '../png-visual-gate.cjs';

const [dir, standalone] = process.argv.slice(2);
assert(dir && standalone, 'Expected two capture directories (--materials and --materials-only)');
const read = (...path) => JSON.parse(readFileSync(join(...path), 'utf8'));
const main = read(dir, 'summary.json');
const only = read(standalone, 'summary.json');
assert.equal(main.browser, only.browser);
assert.equal(main.backend, only.backend);
const astra = ['5-Astra', '6-Astra'];
const verify = (path, rows, expected, single) => {
  assert.deepEqual(rows.map((r) => r.name).sort(), [...expected].sort());
  let pairs = 0,
    inherited = 0;
  const cases = rows.map((r) => {
    assert.equal(r.standalone, single);
    const control = r.name === 'distinct-specular';
    if (control)
      assert.equal(
        r.sha256,
        createHash('sha256')
          .update(readFileSync(join(path, 'control.json')))
          .digest('hex'),
      );
    if (single) {
      assert.equal(r.sha256, main.rows.find((x) => x.name === r.name).sha256);
      assert.equal(r.merged, 0);
      assert.deepEqual(r.differences, {});
    }
    const dirs = ['original', 'rigid', 'materials'].map((mode) => join(path, r.name + '-' + mode));
    const reports = dirs.map((d) => read(d, 'report.json'));
    const frames = dirs.map((d) =>
      readdirSync(d)
        .filter((f) => f.endsWith('.png'))
        .sort(),
    );
    assert.equal(r.frames, r.name === 'frost-warden' || control ? 22 : 18);
    for (const [i, report] of reports.entries()) {
      assert.equal(frames[i].length, r.frames);
      assert.deepEqual(frames[i], frames[0]);
      assert.deepEqual(report.preview, reports[0].preview);
      assert.deepEqual(report.combat, reports[0].combat);
      assert(Object.values(report.combat.remaining).every((n) => n === 0));
      assert.deepEqual(report.counters, r.counters[i]);
      assert.deepEqual(report.draws, [r.before, r.after, r.compact][i]);
      for (const key of ['arena', 'hit', 'windup', 'impact', 'recovery']) {
        const n = report.draws[key];
        const m = report.counters[key];
        assert(n > 0 && m.babylon === n);
        for (const k of ['vertices', 'triangles']) assert.equal(m[k], r.counters[0][key][k]);
        if (i === 2) {
          const prev = r.counters[1][key];
          assert.equal(m.meshes, prev.meshes);
          assert.equal(m.geometryBytes - prev.geometryBytes, r.ranges.uvBytes);
          assert(r.ranges.uvBytes <= 2 * m.vertices);
          if (control) assert.deepEqual(m, prev);
          else assert(m.ranges < prev.ranges && n < prev.babylon);
        }
      }
    }
    for (const file of frames[0]) {
      const [a, b, c] = dirs.map((d) => decodePng(readFileSync(join(d, file))));
      assert.deepEqual([b.width, b.height, b.channels], [c.width, c.height, c.channels]);
      assert(Buffer.from(b.pixels).equals(c.pixels), r.name + ' ' + file);
      const differs = !Buffer.from(a.pixels).equals(b.pixels);
      assert.equal(differs, Object.hasOwn(r.differences, file.slice(0, -4)));
      if (single || control) assert(!differs);
      inherited += Number(differs);
      pairs++;
    }
    assert.deepEqual(r.addedDifferences, {});
    assert.deepEqual(r.originalToCompact, r.differences);
    return {
      name: r.name,
      draws: r.counters.map((c) => c.impact.babylon),
      ranges: r.counters.map((c) => c.impact.ranges),
      uvBytes: r.ranges.uvBytes,
      paletteBytes: r.ranges.paletteBytes,
    };
  });
  return { pairs, exactAgainstPrevious: pairs, changedFromOriginal: inherited, cases };
};
console.log(
  JSON.stringify(
    {
      browser: main.browser,
      backend: main.backend,
      combined: verify(
        dir,
        main.rows,
        [...astra, '5-V2', '6-V2', 'frost-warden', 'distinct-specular'],
        false,
      ),
      standalone: verify(standalone, only.rows, astra, true),
    },
    null,
    2,
  ),
);
