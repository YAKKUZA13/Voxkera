#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { createHash } from 'node:crypto';
import { loadCharacterRecipe, characterRecipeJsonSchema } from '@voxkera/engine-recipe';
import { compileCharacterAsset } from '@voxkera/voxel-core';

export const MAX_INPUT_BYTES = 1_000_000;
const tool = 'voxkera-assets';
export function runtimeVersion(name = '@voxkera/voxel-core') {
  try {
    let dir = path.dirname(fileURLToPath(import.meta.resolve(name)));
    for (let i = 0; i < 8; i++) {
      const file = path.join(dir, 'package.json');
      if (fs.existsSync(file)) { const manifest = JSON.parse(fs.readFileSync(file, 'utf8')); if (manifest.name === name) return manifest.version; }
      const parent = path.dirname(dir); if (parent === dir) break; dir = parent;
    }
  } catch { /* Version metadata is optional; never infer a published version. */ }
  return null;
}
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

export function inspectAsset(asset) {
  const parts = [];
  const allMin = [Infinity, Infinity, Infinity], allMax = [-Infinity, -Infinity, -Infinity];
  const visit = node => {
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (const voxel of node.voxels) [voxel.x, voxel.y, voxel.z].forEach((value, axis) => {
      min[axis] = Math.min(min[axis], value - .5); max[axis] = Math.max(max[axis], value + .5);
      allMin[axis] = Math.min(allMin[axis], value - .5); allMax[axis] = Math.max(allMax[axis], value + .5);
    });
    parts.push([node.name, { voxels: node.voxels.length, bounds: node.voxels.length ? { min, max } : null }]);
    node.children.forEach(visit);
  };
  visit(asset.character.root);
  const byId = new Map(parts), r = asset.recipe;
  return { assetId: r.id, rootPartId: asset.character.root.name,
    partIds: r.parts.map(part => part.id), socketIds: r.sockets.map(socket => socket.id), clipIds: r.clips.map(clip => clip.id),
    bounds: { min: allMin, max: allMax },
    parts: r.parts.map(part => ({ id: part.id, parent: part.parent ?? null, pivot: part.pivot, shapes: part.shapes.length, ...byId.get(part.id) })),
    sockets: r.sockets, palette: r.palette,
    clips: r.clips.map(clip => ({ id: clip.id, duration: clip.duration, loop: clip.loop,
      tracks: clip.tracks.length, keys: clip.tracks.reduce((sum, track) => sum + track.keys.length, 0), events: clip.events?.length ?? 0 })) };
}

export async function execute(args) {
  let parsed;
  try { parsed = parseArgs({ args, allowPositionals: true, options: {
    type: { type: 'string' }, json: { type: 'boolean' }, quiet: { type: 'boolean' },
    help: { type: 'boolean', short: 'h' }, version: { type: 'boolean' },
    out: { type: 'string' }, views: { type: 'string' }, force: { type: 'boolean' }, clip: { type: 'string' }, time: { type: 'string' },
  } }); }
  catch (error) { return { exitCode: 2, report: report('usage', [issue('InvalidArguments', error.message)]) }; }
  const { values, positionals } = parsed;
  if (values.help) return { exitCode: 0, report: { ok: true, tool, usage: 'npm run --silent asset -- <validate|inspect> <file> [--type character-v1] [--json]; schema export character-v1',
    commands: ['validate', 'inspect', 'schema export', 'render <file> --out <directory> [--views front,side,back,three-quarter] [--clip id --time seconds] [--force]', 'review <file> --out <directory> (three passes, game sizes, all-clip pose matrix)'], maxInputBytes: MAX_INPUT_BYTES, exitCodes: { success: 0, internal: 1, input: 2, compile: 3, render: 4, unsupported: 5 } } };
  if (values.version) {
    let version = 'unreleased';
    try { version = JSON.parse(fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version ?? version; } catch { /* Copied repository CLI remains runnable in isolated consumers. */ }
    return { exitCode: 0, report: { ok: true, tool, version, cliContractVersion: 1 } };
  }
  if (values.type && values.type !== 'character-v1') return { exitCode: 5, report: report('input', [issue('UnsupportedDialect', 'Supported dialect: character-v1')]) };
  if (positionals[0] === 'schema') {
    if (positionals.length !== 3 || positionals[1] !== 'export') return { exitCode: 2, report: report('usage', [issue('InvalidArguments', 'Expected schema export character-v1')]) };
    if (positionals[2] !== 'character-v1') return { exitCode: 5, report: report('input', [issue('UnsupportedDialect', 'Supported dialect: character-v1')]) };
    return { exitCode: 0, report: characterRecipeJsonSchema() };
  }
  if (!['validate', 'inspect', 'render', 'review'].includes(positionals[0])) return { exitCode: 5, report: report('usage', [issue('UnsupportedCommand', 'Supported commands: validate, inspect, schema export, render, review')]) };
  if (positionals.length !== 2) return { exitCode: 2, report: report('usage', [issue('InvalidArguments', 'Expected command <local-recipe.json>')]) };
  const result = validateFile(positionals[1]);
  if (positionals[0] === 'render' || positionals[0] === 'review') {
    if (!result.asset) return { ...result, report: { ...result.report, rendered: false } };
    try {
      if(positionals[0]==='review'){const{reviewRecipe}=await import('./review.mjs');return{exitCode:0,report:await reviewRecipe(result,values,runtimeVersion())};}
      const { renderRecipe } = await import('./render.mjs');
      return { exitCode: 0, report: await renderRecipe(result, values, runtimeVersion()) };
    } catch (error) {
      return { exitCode: error.exitCode ?? 4, report: { ...result.report, ok: false, stage: 'render', rendered: false,
        errors: [issue(error.code ?? 'RenderFailure', error.message ?? 'Render job failed')] } };
    }
  }
  if (result.asset && positionals[0] === 'inspect') result.report = { ...result.report, stage: 'inspect',
    sourceHash: createHash('sha256').update(result.text).digest('hex'), runtimeVersion: runtimeVersion(), inspection: inspectAsset(result.asset) };
  return result;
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
