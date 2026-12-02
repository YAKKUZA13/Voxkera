import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { basename, dirname, join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { compile as compileStructs, formatDiagnostic as structsDiagnostic } from '@arv/structs-compiler';
import { compile as compileThreads, formatDiagnostic as threadsDiagnostic } from '@arv/threads-check';
import { helpersOf, keyRegistration } from '@arv/threads/compiled';
import { modes, workloads } from './src/model.mjs';

const root = fileURLToPath(new URL('.', import.meta.url));
const runtime = '@arv/threads';
const source = path => readFile(path, 'utf8').then(text => text.replaceAll('\r\n', '\n'));
const out = join(root, 'dist');
const digest = data => createHash('sha256').update(data).digest('hex');
const assets = new Map([['index.html', await source(join(root, 'index.html'))]]);
const sourceData = {};
const kernels = {};

function metric(text) {
  return { bytes: Buffer.byteLength(text), gzipBytes: gzipSync(text).byteLength, sha256: digest(text) };
}

function getKernels(source) {
  return Object.fromEntries(workloads.map(name => {
    const header = 'export function ' + name + '(';
    const start = source.indexOf(header);
    if (start < 0) throw new Error('Emitted function missing: ' + name);
    const end = source.indexOf('\n}', start);
    if (end < 0) throw new Error('Cannot extract emitted function: ' + name);
    return [name, source.slice(start, end + 2)];
  }));
}

for (const mode of modes) {
  const name = `src/${mode}.ts`;
  const input = await source(join(root, name));
  sourceData[mode] = {
    ...metric(input),
    sourceLines: input.trimEnd().split('\n').length,
    nonblankLines: input.split('\n').filter(line => line.trim()).length,
  };
  if (mode === 'objects' || mode === 'typed') {
    assets.set(`src/${mode}.js`, stripTypeScriptTypes(input));
  }
}

const structsStarted = performance.now();
const structs = compileStructs(join(root, 'tsconfig.structs.json'));
const structsCompileMs = performance.now() - structsStarted;
if (structs.diagnostics.length) throw new Error(structs.diagnostics.map(structsDiagnostic).join('\n'));
if (structs.files.length !== 1 || basename(structs.files[0].fileName) !== 'structs.ts') {
  throw new Error('Unexpected @arv/structs compiler output');
}
const structsCode = structs.files[0].code
  .replace(/(['"])@arv\/structs\/runtime\1/gu, '$1../runtime/structs/emit.js$1')
  .replace(/(['"])@arv\/structs\1/gu, '$1../runtime/structs/index.js$1');
for (const [name, body] of Object.entries(getKernels(structsCode))) {
  if (!body.includes('.addrArray(') || !body.includes('.elem(') || !body.includes('F64:')) {
    throw new Error('Expected compiled numeric @arv/structs address path in ' + name);
  }
  kernels.structs ??= {};
  kernels.structs[name] = body;
}
assets.set('src/structs.js', structsCode);

const threadsStarted = performance.now();
const threads = compileThreads(join(root, 'tsconfig.arv.json'), { runtime, check: true, types: true });
const threadsCompileMs = performance.now() - threadsStarted;
const diagnostics = [...threads.diagnostics, ...threads.typeDiagnostics];
if (diagnostics.length) throw new Error(diagnostics.map(item => threadsDiagnostic(item, root)).join('\n'));
if (threads.files.length !== 1 || basename(threads.files[0].fileName) !== 'arv.ts') {
  throw new Error('Unexpected @arv/threads compiler output');
}
const { code, registered } = threads.files[0];
const helpers = helpersOf(code, runtime);
const arvCode = stripTypeScriptTypes(keyRegistration(code, runtime, 'src/arv.ts'))
  .replace(/(['"])@arv\/threads\1/gu, '$1../runtime/threads/threads.js$1');
for (const [name, body] of Object.entries(getKernels(arvCode))) {
  if (!helpers.F64 || !helpers.outOfBounds || !helpers.I32 ||
      !body.includes(helpers.F64 + '[') || !body.includes(helpers.outOfBounds + '[') ||
      !body.includes(helpers.I32 + '[') || !body.includes('i * 40')) {
    throw new Error('Expected compiled @arv/threads inline 40B row path in ' + name);
  }
  kernels.arv ??= {};
  kernels.arv[name] = body;
}
assets.set('src/arv.js', arvCode);
assets.set('runtime/threads/modules.js',
  registered.length ? 'export default {"src/arv.ts": () => import("../../src/arv.js")};\n' : 'export default {};\n');

const runtimes = {
  threads: dirname(fileURLToPath(import.meta.resolve(runtime))),
  structs: dirname(fileURLToPath(import.meta.resolve('@arv/structs'))),
};
for (const [name, directory] of Object.entries(runtimes)) {
  const extension = name === 'threads' ? '.ts' : '.js';
  for (const file of (await readdir(directory)).filter(file => file.endsWith(extension) && !file.endsWith('.d.ts')).sort()) {
    const text = await source(join(directory, file));
    const emitted = name === 'threads'
      ? stripTypeScriptTypes(text)
        .replace(/(['"])(\.\/[\w-]+)\.ts\1/gu, '$1$2.js$1')
        .replace(/(['"])virtual:threads\/modules\1/gu, '$1./modules.js$1')
      : text;
    assets.set(`runtime/${name}/${basename(file, extension)}.js`, emitted);
  }
}

for (const file of ['page', 'model', 'layout']) {
  assets.set(`src/${file}.mjs`, await source(join(root, 'src', file + '.mjs')));
}

const files = {};
for (const [file, contents] of assets) {
  const path = join(out, file);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, contents);
  files[file] = metric(contents);
}

// Count modules the benchmark driver statically loads, excluding the common harness.
function dependencies(file, visited = new Set()) {
  if (visited.has(file)) return visited;
  if (!assets.has(file)) throw new Error('Missing built module ' + file);
  visited.add(file);
  const imports = /(?:\bfrom\s+|^\s*import\s+)(['"])(\.[^'"]+)\1/gmu;
  for (const [, , target] of assets.get(file).matchAll(imports)) {
    dependencies(posix.normalize(posix.join(posix.dirname(file), target)), visited);
  }
  return visited;
}

const footprints = Object.fromEntries(modes.map(mode => {
  const entry = `src/${mode}.js`;
  const modules = dependencies(entry, mode === 'arv' ? new Set(['runtime/threads/heap.js']) : new Set());
  const runtimeFiles = [...modules].filter(file => file !== entry).sort();
  const runtimeBytes = runtimeFiles.reduce((sum, file) => sum + files[file].bytes, 0);
  const runtimeGzipBytes = runtimeFiles.reduce((sum, file) => sum + files[file].gzipBytes, 0);
  return [mode, { source: sourceData[mode], entry: files[entry], runtimeFiles, runtimeBytes, runtimeGzipBytes }];
}));
const lock = JSON.parse(await readFile(join(root, 'package-lock.json'), 'utf8'));
const packages = Object.fromEntries(Object.entries(lock.packages)
  .filter(([name]) => name.startsWith('node_modules/@arv/') || name === 'node_modules/typescript' ||
    name === 'node_modules/playwright' || name.endsWith('binding-wasm32-wasi') || name === 'node_modules/oxc-transform')
  .map(([name, { version, resolved, integrity }]) => [name, { version, resolved, integrity }]));
const manifest = {
  node: process.version, packages,
  build: {
    structs: { command: 'compile(tsconfig.structs.json), fast and type checking enabled', compileMs: structsCompileMs },
    arv: { command: 'compile(tsconfig.arv.json, { check: true, types: true }), keyRegistration and stripTypeScriptTypes', compileMs: threadsCompileMs },
  },
  kernels, footprints, files,
};
await writeFile(join(out, 'build.json'), JSON.stringify(manifest, null, 2) + '\n');
console.log('H19 compiled eight shared numeric kernels with successful type checks and ARV ownership checks.');
