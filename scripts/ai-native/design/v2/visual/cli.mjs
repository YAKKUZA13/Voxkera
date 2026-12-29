import { readFileSync } from 'node:fs';
import { reviewDesign, verifyReview } from './index.mjs';
const read = (path) => JSON.parse(readFileSync(path, 'utf8'));
try {
  const [first, second, third, out, ...extra] = process.argv.slice(2);
  const replay = first === '--verify';
  if (!second || (replay ? out : !out) || extra.length)
    throw Error('Usage: node cli.mjs DESIGN PLAN TARGET NEW_DIR | --verify DIR [SUMMARY_SHA256]');
  const { summary, sha256 } = replay
    ? await verifyReview({ out: second, expectedSha256: third })
    : await reviewDesign({ base: read(first), plan: read(second), target: read(third), out });
  const { status, selected, history } = summary;
  console.log(
    JSON.stringify(
      {
        replay,
        sha256,
        status,
        selected,
        history: history.map(({ index, decision, measured, reasons }) => ({
          index,
          decision,
          value: measured?.value,
          reasons,
        })),
      },
      null,
      2,
    ),
  );
  if (!replay && !summary.goalMet) process.exitCode = 2;
} catch (e) {
  console.error(e.message);
  process.exitCode = 1;
}
