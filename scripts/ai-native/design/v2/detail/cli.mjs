import { writeFileSync } from 'node:fs';
import { z } from 'zod';
import { readInput } from '../../../cli.mjs';
import { compileWithDetail, detailSchema } from './index.mjs';

function read(file) {
  const input = readInput(file);
  if (input.report) throw new Error(input.report.errors[0].message);
  return JSON.parse(input.text);
}

function main(args) {
  if (args.length === 1 && args[0] === '--schema') return z.toJSONSchema(detailSchema);
  if (args.length !== 3)
    throw new Error(
      'Usage: node scripts/ai-native/design/v2/detail/cli.mjs design.json detail.json new-recipe.json | --schema',
    );
  const { recipe, report } = compileWithDetail(read(args[0]), read(args[1]));
  writeFileSync(args[2], JSON.stringify(recipe) + '\n', { flag: 'wx' });
  return { ok: true, ...report };
}

try {
  console.log(JSON.stringify(main(process.argv.slice(2)), null, 2));
} catch (error) {
  console.error(JSON.stringify({ ok: false, error: error.message, ...error.report }, null, 2));
  process.exitCode = 2;
}
