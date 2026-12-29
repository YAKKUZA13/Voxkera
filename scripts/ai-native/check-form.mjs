import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readInput, validateFile } from './cli.mjs';
import { inspectContacts } from '../../skills/voxkera-assets/scripts/contacts.mjs';
import { inspectForm } from '../../skills/voxkera-assets/scripts/form.mjs';

const sha256 = (text) => createHash('sha256').update(text).digest('hex');

export function measureForm(character, { form, gridHeight, depthRatio }) {
  const measured = inspectForm(character, form);
  for (const [path, value, expected] of [
    ['gridHeight', measured.height, gridHeight],
    ['depthRatio', measured.depth / measured.height, depthRatio],
  ]) {
    if (expected === undefined) continue;
    if (
      !Array.isArray(expected) ||
      expected.length !== 2 ||
      !expected.every(Number.isFinite) ||
      expected[0] < 0 ||
      expected[1] < expected[0]
    )
      throw new Error('Invalid range for ' + path);
    if (value < expected[0] || value > expected[1])
      measured.warnings.push({ path, value, expected });
  }
  return measured;
}

export function checkForm(recipeFile, planFile) {
  if (!recipeFile || !planFile)
    throw new Error('Usage: node scripts/ai-native/check-form.mjs recipe.json intake.json');
  const plan = readInput(planFile);
  if (plan.report)
    return {
      exitCode: plan.exitCode,
      report: { ...plan.report, input: 'intake' },
    };
  const { form, gridHeight, depthRatio } = JSON.parse(plan.text) ?? {};
  if (!form)
    throw new Error(
      'Missing intake.form. Record aspect and rows from the reference before authoring.',
    );
  const input = validateFile(recipeFile);
  if (input.exitCode !== 0) return { exitCode: input.exitCode, report: input.report };
  const measured = measureForm(input.asset.character, { form, gridHeight, depthRatio });
  const ok = measured.warnings.length === 0;
  return {
    exitCode: ok ? 0 : 1,
    report: {
      ok,
      stage: 'form',
      compiled: true,
      visualReview: 'notEvaluated',
      recipeSha256: sha256(input.text),
      intakeSha256: sha256(plan.text),
      contacts: inspectContacts(input.asset.character),
      ...measured,
    },
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { exitCode, report } = checkForm(...process.argv.slice(2));
    console.log(JSON.stringify(report, null, 2));
    process.exitCode = exitCode;
  } catch (error) {
    console.log(JSON.stringify({ ok: false, stage: 'intake', message: error.message }));
    process.exitCode = 2;
  }
}
