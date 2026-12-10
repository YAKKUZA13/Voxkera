import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, copyFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(process.argv[2] ?? '.');
const view = resolve(root, 'apps/web/src/views/Play.tsx');
const source = readFileSync(view, 'utf8');
const marker = 'renderer.render(pause.current);';
if (source.includes('__waveDFrame')) assert.ok(source.includes('__waveDNeedsFirst'));
else {
  assert.equal(source.split(marker).length, 2, 'Expected exactly one gameplay render loop');
  writeFileSync(view, source.replace(marker, `${marker}
          const waveD = window as Window & {
            __waveDFrame?: (...args: unknown[]) => void; __waveDNeedsFirst?: boolean;
          };
          waveD.__waveDFrame?.(
            latest, simMs, waveD.__waveDNeedsFirst && renderer.scene.isReady(),
            renderer.scene.getActiveMeshes().length
          );`));
}
copyFileSync(fileURLToPath(new URL('./pathofbydlo-run.mjs', import.meta.url)), resolve(root, 'scripts/wave-d-run.mjs'));
