import assert from 'node:assert/strict';
import { cp, mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import threads from '@arv/threads/vite';
import { build, preview } from 'vite';

const here = fileURLToPath(new URL('.', import.meta.url));
export const repo = resolve(here, '../../..');
export const example = join(repo, 'examples', 'asset-game');

function replace(source, from, to) {
  assert.equal(source.split(from).length, 2, `Expected one source anchor: ${from}`);
  return source.replace(from, () => to);
}

function patchGame(source) {
  source = `import '../lab/src/experiment';\n${source}`;
  source = replace(source, 'async function load(bytes: Uint8Array) {', 'async function load(bytes: Uint8Array, probe?: any) {');
  source = replace(source, 'function load(bytes: Uint8Array, probe?: any) {', 'function load(bytes: Uint8Array, probe?: any) {\n  const h01 = (globalThis as any).__h01;');
  source = replace(source, "['chest-effect'] }, controller.signal);", "['chest-effect'] }, controller.signal, probe);\n    const held = h01.afterLoad(probe); if (held) await held;");
  source = replace(source, 'if (disposed || ticket !== epoch) { next.dispose(); return; }',
    "if (disposed || ticket !== epoch) { next.dispose(); h01.finish(probe, 'discarded', next.hash); return; }");
  source = replace(source, 'round(); canvas.focus();\n  } catch',
    "round(); canvas.focus();\n    if (probe) scene.onAfterRenderObservable.addOnce(() => h01.finish(probe, 'frame', next.hash));\n  } catch");
  source = replace(source, "} catch (e) { if (!disposed && ticket === epoch) get('load-error').textContent = String(e); }\n}",
    "} catch (e) { h01.finish(probe, 'error', String(e)); if (!disposed && ticket === epoch) get('load-error').textContent = String(e); }\n}");
  source = replace(source, "file.value = ''; if (!selected) return;", "file.value = ''; if (!selected) return;\n  const probe = (globalThis as any).__h01.begin();");
  source = replace(source, 'if (!disposed && ticket === epoch) await load(bytes);',
    "if (!disposed && ticket === epoch) await load(bytes, probe); else (globalThis as any).__h01.finish(probe, 'discarded-read', '');");
  return replace(source, "catch (e) { if (!disposed && ticket === epoch) get('load-error').textContent = String(e); }\n};",
    "catch (e) { (globalThis as any).__h01.finish(probe, 'error', String(e)); if (!disposed && ticket === epoch) get('load-error').textContent = String(e); }\n};");
}

function patchLoader(source) {
  source = replace(source, 'signal?: AbortSignal)', 'signal?: AbortSignal, ticket?: any)');
  return replace(source, 'const template = createCharacterAssetTemplate(scene, compiled.asset);', `const probe = (globalThis as any).__h01.template(hash, compiled.asset.character.root, ticket);
  if (probe.prepare) await probe.prepare();
  if (signal?.aborted || scene.isDisposed) throw new Error('Asset load cancelled');
  const template = (createCharacterAssetTemplate as any)(scene, compiled.asset, {}, probe);
  probe.finish();`);
}

function patchTemplate(source) {
  source = replace(source, 'createCharacterAssetTemplate(scene, input, options = {})',
    'createCharacterAssetTemplate(scene, input, options = {}, probe)');
  return replace(source, 'computeGreedyGeometry(part.voxels, false)',
    '(probe ? probe.mesh(part.name, part.voxels, computeGreedyGeometry) : computeGreedyGeometry(part.voxels, false))');
}

function patchCodec(source) {
  source = replace(source, 'const [a, bytes] = __message(r);', `const probe = (r as { probe?: string } | null)?.probe;
  const start = probe ? performance.timeOrigin + performance.now() : 0;
  const [a, bytes] = __message(r);
  if (probe) {
    const end = performance.timeOrigin + performance.now();
    const channel = new BroadcastChannel('h01-codec');
    channel.postMessage({ id: probe, start, end, bytes });
    channel.close();
  }`);
  return replace(source, 'return __unmessage<R>(a, I32[(this.t + 20) >> 2]);', `const report = (globalThis as any).__h01CodecRead;
      const bytes = I32[(this.t + 20) >> 2];
      if (!report) return __unmessage<R>(a, bytes);
      const start = performance.timeOrigin + performance.now();
      const result = __unmessage<R>(a, bytes);
      const end = performance.timeOrigin + performance.now();
      if ((result as { probe?: string } | null)?.probe) report((result as { probe: string }).probe, { start, end, bytes });
      return result;`);
}

function instrument(patches, seen = new Set()) {
  return {
    name: 'h01-consumer-instrumentation',
    enforce: 'pre',
    transform(source, id) {
      for (const [suffix, patch] of patches) {
        if (!id.endsWith(suffix)) continue;
        seen.add(suffix);
        return { code: patch(source.replaceAll('\r\n', '\n')), map: null };
      }
    },
  };
}

export async function serve(destination) {
  const root = join(destination, 'app');
  await mkdir(root);
  for (const name of ['src', 'public', 'index.html']) await cp(join(example, name), join(root, name), { recursive: true });
  const lab = join(root, 'lab');
  await mkdir(lab);
  await cp(join(here, 'src'), join(lab, 'src'), { recursive: true });
  await cp(join(here, 'tsconfig.json'), join(lab, 'tsconfig.json'));

  const codec = ['/node_modules/@arv/threads/dist/own.ts', patchCodec];
  const patches = [
    [root.replaceAll('\\', '/') + '/src/main.ts', patchGame],
    [root.replaceAll('\\', '/') + '/src/asset-family.ts', patchLoader],
    ['/node_modules/@voxkera/voxel-babylon/dist/character-template.js', patchTemplate],
    codec,
  ];
  const seen = new Set();
  const sawWorker = new Set();
  await build({
    root, configFile: false, logLevel: 'warn',
    plugins: [instrument(patches, seen), threads({ tsconfig: 'lab/tsconfig.json' })],
    worker: { format: 'es', plugins: () => [instrument([codec], sawWorker)] },
    build: { target: 'esnext', chunkSizeWarningLimit: 2500 },
  });
  assert.deepEqual([...seen].sort(), patches.map(([suffix]) => suffix).sort());
  assert.ok(sawWorker.has(codec[0]), 'ARV worker build missed the output codec probe');
  return preview({
    root, configFile: false, logLevel: 'error',
    preview: { host: '127.0.0.1', port: 0, headers: {
      'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp',
    } },
  });
}
