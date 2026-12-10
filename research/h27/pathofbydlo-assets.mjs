import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(process.argv[2] ?? '.');
const path = resolve(root, 'packages/game-client/src/presentation/renderer.ts');
let source = readFileSync(path, 'utf8');
function replace(before, after) {
  assert.equal(source.split(before).length, 2, `Missing or ambiguous source anchor: ${before}`);
  source = source.replace(before, after);
}
if (!source.includes('waveDAssetPolicy')) {
  const newline = source.includes('\r\n') ? '\r\n' : '\n';
  source = source.replaceAll('\r\n', '\n');
  replace('private readonly prefabs = new PrefabMeshCache();', `private readonly waveDAssetPolicy = new URLSearchParams(location.hash.split('?')[1])
    .get('asset-policy') === 'visible' ? 'visible' : 'eager';
  private readonly waveDLoaded = new Set<string>();
  private readonly prefabs = new PrefabMeshCache();`);
  const preload = `    for (const [id, recipe] of Object.entries(options.characterRecipes)) {
      try {
        this.library.load(id, recipe);
      } catch (error) {
        // eslint-disable-next-line no-console
        console.warn(\`[renderer] character '\${id}' unavailable\`, error);
      }
    }`;
  replace(preload, `    if (this.waveDAssetPolicy === 'eager') {
      for (const id of Object.keys(options.characterRecipes)) this.waveDPrepareCharacter(id);
    }`);
  replace('  private syncEntities(snapshot: FrameSnapshot): void {', `  private waveDPrepareCharacter(id: string): void {
    if (this.waveDLoaded.has(id) || !Object.hasOwn(this.options.characterRecipes, id)) return;
    this.waveDLoaded.add(id);
    const started = performance.now();
    let ok = false;
    try {
      this.library.load(id, this.options.characterRecipes[id]);
      ok = true;
    } catch (error) {
      console.warn(\`[renderer] character '\${id}' unavailable\`, error);
    } finally {
      (window as Window & { __waveDAsset?: (...args: unknown[]) => void }).__waveDAsset?.(
        id, started, performance.now(), ok,
      );
    }
  }

  private syncEntities(snapshot: FrameSnapshot): void {`);
  replace('          const template = this.library.get(characterId);', `          if (this.waveDAssetPolicy === 'visible') this.waveDPrepareCharacter(characterId);
          const template = this.library.get(characterId);`);
  writeFileSync(path, source.replaceAll('\n', newline));
}
