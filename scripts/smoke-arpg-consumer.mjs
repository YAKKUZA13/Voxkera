import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';
import { root, npm, run, removeOwned } from './lib.mjs';
import { pack } from './pack.mjs';

const source = path.resolve(process.env.ARPG_ROOT ?? path.join(root, '../PathOfBydlo/voxkera-arpg'));
assert.ok(fs.existsSync(path.join(source, 'packages/game-client/package.json')), 'Set ARPG_ROOT to the real ARPG checkout');
const output = path.join(root, 'artifacts/engineering/arpg-consumer');
fs.mkdirSync(output, { recursive: true });
const packed = pack();
const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'voxkera-arpg-consumer-'));
let ok = false;
const log = (name, fn) => {
  const text = fn(); fs.writeFileSync(path.join(output, `${name}.log`), text);
  console.log(`PASS isolated ARPG ${name}`); return text;
};
try {
  for (const name of ['package.json', 'package-lock.json', 'tsconfig.json', 'vitest.config.ts', 'packages', 'apps', 'assets', 'scripts', 'tests']) {
    const from = path.join(source, name);
    if (fs.existsSync(from)) fs.cpSync(from, path.join(sandbox, name), { recursive: true,
      filter: file => !['node_modules', 'dist', 'artifacts', '.git'].includes(path.basename(file)) });
  }
  log('link', () => run(['scripts/link-voxkera-artifacts.mjs', path.join(packed.output, 'manifest.json')], sandbox));
  log('install', () => npm(['install', '--ignore-scripts', '--no-audit', '--no-fund'], sandbox));
  for (const entry of packed.manifest.packages) assert.ok(!fs.lstatSync(path.join(sandbox, 'node_modules', entry.name)).isSymbolicLink());
  log('preflight', () => npm(['run', 'smoke:engine'], sandbox));
  log('verify', () => npm(['run', 'verify'], sandbox));
  log('build', () => npm(['run', 'build'], sandbox));
  log('browser', () => run(['scripts/engine-browser-smoke.mjs', '--require-isolated'], sandbox));
  const browserOutput = path.join(sandbox, 'artifacts/engine-consumer');
  if (fs.existsSync(browserOutput)) fs.cpSync(browserOutput, path.join(output, 'browser'), { recursive: true });
  fs.writeFileSync(path.join(output, 'report.json'), JSON.stringify({
    ok: true, isolatedTarballs: true, source, packages: packed.manifest.packages.map(({ name, sha256, integrity }) => ({ name, sha256, integrity })),
    checks: ['preflight', 'typecheck', 'boundaries', 'unit/integration', 'production build', 'browser renderer lifecycle'],
  }, null, 2) + '\n');
  ok = true;
} finally {
  if (ok && process.env.KEEP_ARPG_CONSUMER !== '1') removeOwned(sandbox, os.tmpdir());
  else console.log(`ARPG sandbox retained: ${sandbox}`);
}
