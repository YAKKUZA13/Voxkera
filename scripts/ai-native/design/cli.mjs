import { writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { readInput } from '../cli.mjs';
import { compileDesign } from './compile.mjs';
import { fitDesign } from './fit.mjs';
import { designJsonSchema } from './schema.mjs';
const sha = (text) => createHash('sha256').update(text).digest('hex');
const pretty = (value) => JSON.stringify(value, null, 2) + '\n';
function read(file) {
  const input = readInput(file);
  if (input.report) throw new Error(input.report.errors[0].message);
  return { data: JSON.parse(input.text), hash: sha(input.text) };
}
function main(args) {
  if (args.length === 1 && args[0] === '--schema') return designJsonSchema();
  const fitting = args[0] === '--fit';
  if (args.length !== (fitting ? 4 : 2))
    throw new Error(
      'Usage: node scripts/ai-native/design/cli.mjs design.json new-recipe.json | --fit design.json plan.json new-directory | --schema',
    );
  const input = read(args[fitting ? 1 : 0]),
    plan = fitting ? read(args[2]) : null;
  const result = fitting ? fitDesign(input.data, plan.data) : compileDesign(input.data);
  const text = JSON.stringify(result.recipe) + '\n';
  if (Buffer.byteLength(text) > 1000000)
    throw new Error('Generated recipe exceeds the game file limit');
  const report = { ok: true, sourceSha256: input.hash, recipeSha256: sha(text), ...result.report };
  if (!fitting) {
    writeFileSync(args[1], text, { flag: 'wx' });
    return report;
  }
  const { initial, adjustment, trials, measured } = result;
  const designText = pretty(result.design);
  Object.assign(report, {
    ok: !measured.warnings.length,
    compiled: true,
    planSha256: plan.hash,
    designSha256: sha(designText),
    initial,
    adjustment,
    trials,
    measured,
  });
  const dir = args[3];
  mkdirSync(dir);
  try {
    for (const [file, content] of [
      ['design.json', designText],
      ['recipe.json', text],
      ['report.json', pretty(report)],
    ])
      writeFileSync(join(dir, file), content, { flag: 'wx' });
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }
  if (!report.ok) process.exitCode = 1;
  return report;
}
try {
  process.stdout.write(pretty(main(process.argv.slice(2))));
} catch (error) {
  console.error(JSON.stringify({ ok: false, error: error.message }));
  process.exitCode = 2;
}
