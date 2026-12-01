import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { compile, formatDiagnostic } from '@arv/threads-check';
import { helpersOf, keyRegistration, registration } from '@arv/threads/compiled';

const root = fileURLToPath(new URL('.', import.meta.url));
const runtime = '@arv/threads';
const runtimeDir = dirname(fileURLToPath(import.meta.resolve(runtime)));
const sourceDir = join(root, 'src');
const files = (await readdir(sourceDir)).filter(file => /(?:\.ts|\.mjs)$/u.test(file)).sort();
const runtimeFiles = (await readdir(runtimeDir)).filter(file => file.endsWith('.ts') && !file.endsWith('.d.ts')).sort();
const sha256 = contents => createHash('sha256').update(contents).digest('hex');
const buildDir = join(root, 'dist');
await mkdir(buildDir, { recursive: true });

const specifiers = {
  [runtime]: '../runtime/threads.js',
  [`${runtime}/browser`]: '../runtime/browser.js',
  [`${runtime}/heap`]: '../runtime/heap.js',
};
const browserSource = source => source.replace(
  /(['"])(@arv\/threads(?:\/browser|\/heap)?)\1/gu,
  (_, quote, specifier) => `${quote}${specifiers[specifier]}${quote}`,
);
const runtimeSource = source => source
  .replace(/(['"])(\.\/[\w-]+)\.ts\1/gu, '$1$2.js$1')
  .replace(/(['"])virtual:threads\/modules\1/gu, '$1./modules.js$1');
const kernelFile = 'src/arv-kernel.js';
const loweredKernels = {
  readFields: { floats: true, bounds: true },
  writeFields: { floats: true, bounds: true },
  walkRows: { floats: true, bounds: true },
  readNested: { floats: true, bounds: true, quiescent: true },
  applyTyped: { floats: true },
  callTyped: { bounds: true },
  callBoxed: { boxing: true, bounds: true },
  readNumbers: { floats: true, bounds: true },
};

function inspect(emitted, source, variant) {
  const helpers = helpersOf(source, runtime);
  const entries = {};
  for (const [name, expected] of Object.entries(loweredKernels)) {
    const declaration = new RegExp(`^(?:export )?function ${name}\\(`, 'mu');
    const index = emitted.search(declaration);
    if (index < 0) throw new Error(`Missing emitted function ${name}`);
    const remainder = emitted.slice(index);
    const end = remainder.slice(1).search(/^(?:export )?function \w+\(/mu);
    if (end < 0) throw new Error(`Missing next emitted declaration after ${name}`);
    const body = remainder.slice(0, end + 1).trimEnd();
    const has = (helper, operator) => Boolean(helpers[helper] && body.includes(helpers[helper] + operator));
    const flags = {
      floats: has('F64', '['), boxing: has('box', '(') || has('unbox', '('),
      quiescent: has('quiescent', '('), bounds: has('outOfBounds', '['),
    };
    for (const [flag, observed] of Object.entries(flags)) {
      if (observed !== (variant === 'compiled' && Boolean(expected[flag]))) {
        throw new Error(`Unexpected ${variant} lowering for ${name} (${flag})\n${body}`);
      }
    }
    if (variant === 'compiled' && name === 'readNested' && !has('I32', '[')) {
      throw new Error('Nested read did not load a linked address');
    }
    entries[name] = { ...flags, body };
  }
  return entries;
}

async function emit(variant, projectFiles) {
  const started = performance.now();
  const directory = join(buildDir, variant);
  const contents = new Map([['index.html', await readFile(join(root, 'index.html'), 'utf8')]]);
  const modules = [];
  let kernels;
  for (const file of files) {
    const path = join(sourceDir, file);
    const name = `src/${basename(file, '.ts')}${file.endsWith('.ts') ? '.js' : ''}`;
    const original = await readFile(path, 'utf8');
    if (file.endsWith('.mjs')) {
      contents.set(name, original);
      continue;
    }
    const lowered = projectFiles.get(path);
    if (!lowered) throw new Error(`Missing compiler output for ${relative(root, path)}`);
    const key = `src/${file}`;
    const source = variant === 'compiled'
      ? lowered.code
      : original + registration(original, runtime, lowered.code).tail;
    const emitted = browserSource(stripTypeScriptTypes(keyRegistration(source, runtime, key)));
    if (lowered.registered.length) modules.push(`  ${JSON.stringify(key)}: () => import('../${name}'),`);
    if (name === kernelFile) {
      kernels = inspect(emitted, source, variant);
    }
    contents.set(name, emitted);
  }
  for (const file of runtimeFiles) {
    const original = await readFile(join(runtimeDir, file), 'utf8');
    contents.set(`runtime/${basename(file, '.ts')}.js`, runtimeSource(stripTypeScriptTypes(original)));
  }
  contents.set('runtime/modules.js', `export default {\n${modules.join('\n')}\n};\n`);

  const assets = {};
  for (const [name, source] of contents) {
    const path = join(directory, name);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, source);
    assets[name] = { bytes: Buffer.byteLength(source), gzipBytes: gzipSync(source).length, sha256: sha256(source) };
  }
  if (!kernels) throw new Error(`Missing ${variant} kernel audit`);
  return { emitMs: performance.now() - started, assets, kernels };
}

const buildTrials = [];
const inspections = {};
for (let run = 0; run < 5; run++) {
  const started = performance.now();
  const output = compile(join(root, 'tsconfig.json'), { runtime, check: true, types: true });
  const compileMs = performance.now() - started;
  const diagnostics = [...output.diagnostics, ...output.typeDiagnostics];
  if (diagnostics.length) throw new Error(diagnostics.map(diagnostic => formatDiagnostic(diagnostic, root)).join('\n'));
  const projectFiles = new Map(output.files.map(file => [resolve(file.fileName), file]));
  for (const variant of run % 2 ? ['erased', 'compiled'] : ['compiled', 'erased']) {
    const emitted = await emit(variant, projectFiles);
    if (run && JSON.stringify(inspections[variant].assets) !== JSON.stringify(emitted.assets)) {
      throw new Error(`Non-deterministic ${variant} assets`);
    }
    inspections[variant] = emitted;
  }
  buildTrials.push({ compileMs, compiledEmitMs: inspections.compiled.emitMs, erasedEmitMs: inspections.erased.emitMs });
}

for (const name of Object.keys(inspections.compiled.assets).filter(name => (
  name.startsWith('runtime/') || !name.startsWith('src/arv')
))) {
  if (inspections.compiled.assets[name].sha256 !== inspections.erased.assets[name].sha256) {
    throw new Error(`Unexpected variant difference in ${name}`);
  }
}
await writeFile(join(buildDir, 'build.json'), JSON.stringify({ buildTrials, inspections }, null, 2) + '\n');
console.log('H06 ownership and types check passed. Five builds and eight emitted functions verified.');
