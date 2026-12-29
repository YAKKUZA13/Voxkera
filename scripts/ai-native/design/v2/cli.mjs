import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { writeFileSync, readFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { readInput } from '../../cli.mjs';
import { compileDesignV2, prepareDesignV2, designV2JsonSchema } from './index.mjs';
import { reviewDesign, verifyReview } from './visual/index.mjs';

const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const pretty = (value) => JSON.stringify(value, null, 2) + '\n';
function read(file) {
  const input = readInput(file);
  if (input.report) throw new Error(input.report.errors[0].message);
  return JSON.parse(input.text);
}

async function main(args) {
  const [cmd, file, plan, target, dir] = args;
  if (cmd === '--schema' && args.length === 1) return designV2JsonSchema();
  if (args.length === 2 && !cmd.startsWith('--')) {
    const { recipe, report } = compileDesignV2(read(cmd));
    const text = JSON.stringify(recipe) + '\n';
    writeFileSync(file, text, { flag: 'wx' });
    return { ok: true, recipeSha256: sha(text), ...report };
  }
  const replay = cmd === '--verify';
  if (!(replay && [2, 3].includes(args.length)) && !(cmd === '--review' && args.length === 5))
    throw new Error(
      'Usage: DESIGN NEW_RECIPE | --schema | --review DESIGN PLAN TARGET NEW_DIR | --verify DIR [SHA256]',
    );
  const root = replay ? file : dir;
  const source = join(root, 'source-v2.json');
  const input = read(replay ? source : file);
  const { base, compile } = prepareDesignV2(input);
  const out = join(root, 'review');
  function record(name, text) {
    const path = join(root, name);
    if (!replay) writeFileSync(path, text, { flag: 'wx' });
    else assert.equal(sha(readFileSync(path)), sha(text), 'Changed ' + name);
  }
  if (!replay) {
    mkdirSync(root);
    record('source-v2.json', pretty(input));
  } else {
    if (plan)
      assert.equal(sha(readFileSync(join(root, 'result.json'))), plan, 'Result hash mismatch');
    assert.deepEqual(read(join(out, 'source.json')), base, 'Wrong source');
  }
  const run = replay
    ? await verifyReview({ out, compile })
    : await reviewDesign({ base, compile, out, plan: read(plan), target: read(target) });
  const design = { ...input, base: run.design };
  const { recipe, report } = compileDesignV2(design);
  const recipeText = JSON.stringify(recipe) + '\n';
  assert.equal(
    sha(recipeText),
    sha(readFileSync(join(out, 'recipe.json'))),
    'Selected recipe mismatch',
  );
  record('design-v2.json', pretty(design));
  const { status, goalMet, selected, attempts, humanApproval } = run.summary;
  const result = {
    status,
    goalMet,
    selected,
    attempts,
    humanApproval,
    sourceSha256: sha(readFileSync(source)),
    designSha256: sha(pretty(design)),
    recipeSha256: sha(recipeText),
    reviewSha256: run.sha256,
    report,
  };
  record('result.json', pretty(result));
  if (!goalMet && !replay) process.exitCode = 1;
  return {
    replay,
    status,
    goalMet,
    selected,
    attempts,
    humanApproval,
    resultSha256: sha(pretty(result)),
  };
}
try {
  console.log(JSON.stringify(await main(process.argv.slice(2)), null, 2));
} catch (e) {
  console.error(JSON.stringify({ ok: false, error: e.message, ...e.report }));
  process.exitCode = 2;
}
