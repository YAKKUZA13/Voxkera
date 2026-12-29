import { writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { readInput } from '../../../cli.mjs';
import { compileGeometry } from './index.mjs';

function read(path) {
  const input = readInput(path);
  if (input.report) throw new Error(path + ' ' + input.report.errors[0].message);
  return JSON.parse(input.text);
}

try {
  const [base, requests, output] = process.argv.slice(2);
  if (process.argv.length !== 5)
    throw new Error(
      'Usage: node scripts/ai-native/design/v2/geometry/cli.mjs design.json geometry.json new-recipe.json',
    );
  const { recipe, report } = compileGeometry(read(base), read(requests));
  const text = JSON.stringify(recipe) + '\n';
  writeFileSync(output, text, { flag: 'wx' });
  console.log(
    JSON.stringify(
      {
        ok: true,
        bytes: Buffer.byteLength(text),
        sha256: createHash('sha256').update(text).digest('hex'),
        ...report,
      },
      null,
      2,
    ),
  );
} catch (error) {
  console.error(JSON.stringify({ ok: false, error: error.message }));
  process.exitCode = 2;
}
