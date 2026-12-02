import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { API } from 'typescript/sync';
import { lower, arvJavaScript, publishArv } from './arv-build.mjs';
import { cases } from './cases.mjs';

const root = fileURLToPath(new URL('.', import.meta.url));
const out = join(root, 'dist');
const digest = data => createHash('sha256').update(data).digest('hex');
const read = name => readFile(join(root, name), 'utf8');
const sources = ['src/work.ts', 'src/sab.ts', 'src/sab-worker.ts', 'src/arv.ts'];
const assets = new Map([
  ['index.html', await read('index.html')],
  ['src/page.mjs', await read('src/page.mjs')],
  ['src/reference.mjs', await read('src/reference.mjs')],
]);
const original = Object.fromEntries(await Promise.all(sources.map(async name => [name, await read(name)])));
const api = new API({ cwd: root });
const compiler = [];
const mutations = [];
let arvLowering;

function checkTS(tsconfig) {
  const snapshot = api.createSnapshot({ openProjects: [tsconfig] });
  try {
    const project = snapshot.getConfiguredProject(tsconfig);
    if (!project) throw new Error(`TypeScript could not open ${tsconfig}`);
    const program = project.program;
    return [...program.getConfigFileParsingDiagnostics(), ...program.getSyntacticDiagnostics(),
      ...program.getSemanticDiagnostics(), ...program.getGlobalDiagnostics()];
  } finally {
    snapshot.dispose();
  }
}

async function write(path, data) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, data);
}

try {
  let checkedArv;
  for (let block = 0; block < 7; block++) {
    for (const mode of block % 2 === 0 ? ['sab', 'arv'] : ['arv', 'sab']) {
      const config = join(root, `tsconfig.${mode}.json`);
      const begun = performance.now();
      if (mode === 'sab') {
        const diagnostics = checkTS(config);
        assert.equal(diagnostics.length, 0, JSON.stringify(diagnostics));
      } else {
        checkedArv = lower(config, api);
        assert.equal(checkedArv.diagnostics.length + checkedArv.typeDiagnostics.length, 0,
          JSON.stringify([...checkedArv.diagnostics, ...checkedArv.typeDiagnostics]));
      }
      compiler.push({ mode, block, elapsedMs: performance.now() - begun });
    }
  }
  for (const file of sources.filter(name => !name.endsWith('/arv.ts'))) {
    assets.set(file.replace(/\.ts$/u, '.js'), stripTypeScriptTypes(original[file]));
  }
  arvLowering = await publishArv(root, checkedArv, assets);

  for (const item of cases) {
    for (const mode of ['sab', 'arv']) {
      const project = join(root, 'artifacts', 'dx-input', mode, item.id);
      const config = join(project, 'tsconfig.json');
      await write(join(project, 'case.ts'), item.source[mode]);
      await write(config, JSON.stringify({
        extends: relative(project, join(root, 'tsconfig.json')).replaceAll('\\', '/'),
        include: ['case.ts'],
      }));
      const file = `cases/${mode}/${item.id}.js`;
      const plain = [...new Set(checkTS(config).map(d => d.code))];
      let extra = [];
      let source;
      if (mode === 'arv') {
        const result = lower(config, api);
        extra = result.diagnostics.map(({ code, line, col, message }) => ({ code, line, col, message }));
        assert.deepEqual([...new Set(result.typeDiagnostics.map(d => d.code))], plain);
        if (!plain.length && !extra.length) source = arvJavaScript(result.files[0], file, '../../runtime/');
      } else if (!plain.length) {
        source = stripTypeScriptTypes(item.source.sab);
      }
      if (source !== undefined) assets.set(file, source);
      mutations.push({ id: item.id, mode, control: item.control ?? false, expected: item.expected,
        plain, extra, file: source === undefined ? null : file, sha256: digest(item.source[mode]) });
    }
  }
} finally {
  api.close();
}

const loc = source => source.split(/\r?\n/u).filter(line => {
  const trimmed = line.trim();
  return trimmed && !trimmed.startsWith('//');
}).length;
const files = {};
for (const [file, contents] of assets) {
  const data = Buffer.from(contents);
  await write(join(out, file), data);
  files[file] = { sha256: digest(data), bytes: data.length, gzipBytes: gzipSync(data).length };
}
const inputLoc = Object.fromEntries(Object.entries(original).map(([name, source]) => [name, loc(source)]));
const integrated = {
  files: inputLoc,
  sabBackendLoc: inputLoc['src/sab.ts'] + inputLoc['src/sab-worker.ts'],
  arvBackendLoc: inputLoc['src/arv.ts'],
  arvStaticAdapterLoc: loc(await read('arv-build.mjs')),
};
const manifest = { compiler, files, arvLowering, mutations, integrated };
await write(join(out, 'build.json'), JSON.stringify(manifest, null, 2) + '\n');
console.log(`H10 builds checked, ARV lowering verified, ${mutations.length} diagnostic cases compiled.`);
