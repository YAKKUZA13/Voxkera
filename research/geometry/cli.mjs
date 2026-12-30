import { statSync, readFileSync, writeFileSync } from 'node:fs';
import { CHARACTER_LIMITS } from '@voxkera/engine-recipe';
import { bindEdit, compileEdit, compareEdit } from './compiler.mjs';

function read(path, limit) {
  if (statSync(path).size > limit * 4) throw new Error('Oversized input ' + path);
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(readFileSync(path));
}
async function run([cmd, file, ...args]) {
  if (
    !(
      (cmd === 'bind' && args.length === 3) ||
      (cmd === 'estimate' && args.length === 1) ||
      (['bake', 'compare'].includes(cmd) && args.length === 2)
    )
  )
    throw new Error(
      'bind BASE PART START COUNT | estimate BASE EDIT | bake BASE EDIT NEW_FILE | compare BASE EDIT CANDIDATE',
    );
  const source = read(file, CHARACTER_LIMITS.jsonChars);
  if (cmd === 'bind')
    return bindEdit(source, { part: args[0], start: Number(args[1]), count: Number(args[2]) });
  const edit = read(args[0], 65536);
  if (cmd === 'compare')
    return compareEdit(source, edit, read(args[1], CHARACTER_LIMITS.jsonChars));
  const result = await compileEdit(source, edit, {
    estimateOnly: cmd === 'estimate',
  });
  if (result.ok && cmd === 'bake') {
    writeFileSync(args[1], result.text, { flag: 'wx' });
    return { ok: true, report: result.report };
  }
  return result;
}
const result = await run(process.argv.slice(2)).catch((e) => ({
  ok: false,
  errors: [{ path: '/', code: e.code ?? 'CommandError', message: e.message }],
}));
if (result.ok) console.log(JSON.stringify(result.edit ?? result, null, 2));
else {
  console.error(JSON.stringify(result));
  process.exitCode = 1;
}
