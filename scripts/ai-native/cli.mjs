#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { loadCharacterRecipe } from '@voxkera/engine-recipe';
import { compileCharacterAsset } from '@voxkera/voxel-core';

export const MAX_INPUT_BYTES = 1_000_000;
const tool = 'voxkera-assets';
const issue = (code, message, pointer = '/') => ({ code, path: pointer, severity: 'error', message });
const report = (stage, errors, validated = false) => ({ ok: false, dialect: 'character-v1', schemaVersion: 1,
  stage, validated, compiled: false, stats: null, errors: [...errors].map(error => ({ ...error, severity: 'error' }))
    .sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : a.code < b.code ? -1 : a.code > b.code ? 1 : 0) });

/** Read at most the fixed byte ceiling plus one, even if a regular file grows. */
export function readInput(file) {
  if (/^[a-z][a-z\d+.-]*:\/\//i.test(file)) return { exitCode: 5, report: report('input', [issue('UnsupportedInput', 'Use a local recipe file, not a URL')]) };
  let fd;
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile()) return { exitCode: 2, report: report('input', [issue('NotAFile', 'Recipe input must be a regular file')]) };
    if (stat.size > MAX_INPUT_BYTES) return { exitCode: 2, report: report('input', [issue('InputLimit', `Input exceeds ${MAX_INPUT_BYTES} bytes`)]) };
    fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK ?? 0));
    if (!fs.fstatSync(fd).isFile()) return { exitCode: 2, report: report('input', [issue('NotAFile', 'Recipe input must be a regular file')]) };
    const buffer = Buffer.alloc(MAX_INPUT_BYTES + 1);
    let total = 0;
    while (total < buffer.length) {
      const count = fs.readSync(fd, buffer, total, buffer.length - total, null);
      if (!count) break;
      total += count;
    }
    if (total > MAX_INPUT_BYTES) return { exitCode: 2, report: report('input', [issue('InputLimit', `Input exceeds ${MAX_INPUT_BYTES} bytes`)]) };
    try { return { text: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buffer.subarray(0, total)) }; }
    catch { return { exitCode: 2, report: report('input', [issue('InvalidEncoding', 'Recipe input must be valid UTF-8')]) }; }
  } catch (error) {
    return { exitCode: 2, report: report('input', [issue('FileReadError', `Cannot read recipe file (${error.code ?? 'IO_ERROR'})`)]) };
  } finally { if (fd !== undefined) fs.closeSync(fd); }
}

export function validateFile(file) {
  const input = readInput(file);
  if (input.report) return input;
  const loaded = loadCharacterRecipe(input.text);
  if (!loaded.ok) {
    const codes = new Set(loaded.errors.map(error => error.code));
    const stage = codes.has('InvalidJson') ? 'parse' : codes.has('InputLimit') ? 'input'
      : codes.has('InvalidStructure') || codes.has('CollectionLimit') ? 'structure' : 'semantic';
    return { exitCode: 2, report: report(stage, loaded.errors) };
  }
  const compiled = compileCharacterAsset(loaded.recipe);
  if (!compiled.ok) return { exitCode: 3, report: report('compile', compiled.errors, true) };
  return { exitCode: 0, asset: compiled.asset, text: input.text, report: { ok: true, dialect: 'character-v1', schemaVersion: 1,
    stage: 'compile', validated: true, compiled: true, stats: compiled.asset.metrics, errors: [] } };
}

export async function execute(args) {
  let parsed;
  try { parsed = parseArgs({ args, allowPositionals: true, options: {
    type: { type: 'string' }, json: { type: 'boolean' }, quiet: { type: 'boolean' },
    help: { type: 'boolean', short: 'h' }, version: { type: 'boolean' },
  } }); }
  catch (error) { return { exitCode: 2, report: report('usage', [issue('InvalidArguments', error.message)]) }; }
  const { values, positionals } = parsed;
  if (values.help) return { exitCode: 0, report: { ok: true, tool, usage: 'npm run --silent asset -- validate <file> [--type character-v1] [--json] [--quiet]',
    commands: ['validate'], maxInputBytes: MAX_INPUT_BYTES, exitCodes: { success: 0, internal: 1, input: 2, compile: 3, render: 4, unsupported: 5 } } };
  if (values.version) {
    let version = 'unreleased';
    try { version = JSON.parse(fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version ?? version; } catch { /* Copied repository CLI remains runnable in isolated consumers. */ }
    return { exitCode: 0, report: { ok: true, tool, version, cliContractVersion: 1 } };
  }
  if (positionals[0] !== 'validate') return { exitCode: 5, report: report('usage', [issue('UnsupportedCommand', 'Supported command: validate')]) };
  if (values.type && values.type !== 'character-v1') return { exitCode: 5, report: report('input', [issue('UnsupportedDialect', 'Supported dialect: character-v1')]) };
  if (positionals.length !== 2) return { exitCode: 2, report: report('usage', [issue('InvalidArguments', 'Expected validate <local-recipe.json>')]) };
  return validateFile(positionals[1]);
}

export async function main(args = process.argv.slice(2)) {
  let result;
  try { result = await execute(args); }
  catch { result = { exitCode: 1, report: report('internal', [issue('InternalError', 'Unexpected asset tool failure')]) }; }
  // A single deterministic object on stdout in every mode; quiet never hides data.
  process.stdout.write(JSON.stringify(result.report) + '\n');
  process.exitCode = result.exitCode;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
