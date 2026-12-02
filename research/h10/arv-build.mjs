import { readFile, readdir } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { basename, dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compile } from '@arv/threads-check';
import { helpersOf, keyRegistration } from '@arv/threads/compiled';

const runtime = '@arv/threads';

export function lower(config, api) {
  return compile(config, { runtime, check: true, types: true, api });
}

export function arvJavaScript(file, name, prefix) {
  return stripTypeScriptTypes(keyRegistration(file.code, runtime, name))
    .replace(/(['"])@arv\/threads\/browser\1/gu, `$1${prefix}browser.js$1`)
    .replace(/(['"])@arv\/threads\1/gu, `$1${prefix}threads.js$1`);
}

export async function publishArv(root, result, assets) {
  const kernel = result.files.find(file => basename(file.fileName) === 'arv.ts');
  if (!kernel?.registered.includes('processLane')) throw new Error('Expected registered ARV kernel');
  const helpers = helpersOf(kernel.code, runtime);
  const strideBytes = 56;
  const fieldOffsetsBytes = [8, 16, 24, 32, 40, 48];
  const directFields = fieldOffsetsBytes.every(offset => kernel.code.includes(`${helpers.F64}[(row >> 3) + ${offset / 8}]`));
  if (!helpers.F64 || !helpers.newSharedArray || !helpers.outOfBounds || !directFields ||
      !kernel.code.includes(`i * ${strideBytes}`)) {
    throw new Error('ARV kernel did not lower to the expected inline f64 layout');
  }
  const modules = [];
  for (const file of result.files) {
    const name = relative(root, file.fileName).replaceAll('\\', '/');
    const js = name.replace(/\.ts$/u, '.js');
    const emitted = arvJavaScript(file, name, '../runtime/');
    if (assets.has(js) && assets.get(js).replace(/\s/gu, '') !== emitted.replace(/\s/gu, '')) {
      throw new Error(`The shared numeric code differs: ${js}`);
    }
    if (!assets.has(js)) assets.set(js, emitted);
    if (file.registered.length) modules.push(`  ${JSON.stringify(name)}: () => import('../${js}'),`);
  }
  const runtimeDir = dirname(fileURLToPath(import.meta.resolve(runtime)));
  for (const name of (await readdir(runtimeDir)).sort().filter(file => file.endsWith('.ts') && !file.endsWith('.d.ts'))) {
    const js = stripTypeScriptTypes(await readFile(join(runtimeDir, name), 'utf8'))
      .replace(/(['"])(\.\/[\w-]+)\.ts\1/gu, '$1$2.js$1')
      .replace(/(['"])virtual:threads\/modules\1/gu, '$1./modules.js$1');
    assets.set(`runtime/${basename(name, '.ts')}.js`, js);
  }
  assets.set('runtime/modules.js', `export default {\n${modules.join('\n')}\n};\n`);
  return { helpers, strideBytes, fieldOffsetsBytes };
}
