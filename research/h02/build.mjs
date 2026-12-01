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

const compileStart = performance.now();
const output = compile(join(root, 'tsconfig.json'), { runtime, check: true, types: true });
const compileMs = performance.now() - compileStart;
const diagnostics = [...output.diagnostics, ...output.typeDiagnostics];
if (diagnostics.length) {
  throw new Error(diagnostics.map(diagnostic => formatDiagnostic(diagnostic, root)).join('\n'));
}
const projectFiles = new Map(output.files.map(file => [resolve(file.fileName), file]));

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
const inspections = {};

for (const variant of ['compiled', 'erased']) {
  const started = performance.now();
  const directory = join(buildDir, variant);
  const contents = new Map([['index.html', await readFile(join(root, 'index.html'), 'utf8')]]);
  const modules = [];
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
      const body = emitted.match(/export function arvKernel[\s\S]+?\n\}/u)?.[0];
      if (!body) throw new Error(`Missing ${variant} kernel in emitted JavaScript`);
      const { F64: f64, box, unbox } = helpersOf(source, runtime);
      const directAccess = Boolean(f64 && body.includes(`${f64}[`));
      const propertyAccess = /particle\.(?:x|y|vx|vy)\b/u.test(body);
      const boxing = [box, unbox].some(helper => helper && body.includes(`${helper}(`));
      if (directAccess !== (variant === 'compiled') || propertyAccess !== (variant === 'erased') || boxing) {
        throw new Error(`Unexpected ${variant} field lowering\n${body}`);
      }
      inspections[variant] = { directAccess, propertyAccess, boxing, emittedKernel: body };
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
  Object.assign(inspections[variant], { emitMs: performance.now() - started, assets });
}

for (const name of Object.keys(inspections.compiled.assets).filter(name => (
  name.startsWith('runtime/') || !name.startsWith('src/arv')
))) {
  if (inspections.compiled.assets[name].sha256 !== inspections.erased.assets[name].sha256) {
    throw new Error(`Unexpected variant difference in ${name}`);
  }
}
await writeFile(join(buildDir, 'build.json'), JSON.stringify({ compileMs, inspections }, null, 2) + '\n');
console.log(`H02 ownership and types check passed, compiled and erased kernels verified (${Math.round(compileMs)} ms)`);
