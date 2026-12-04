import type { Scene } from '@babylonjs/core/scene.js';
import { loadCharacterRecipe, CHARACTER_LIMITS } from '@voxkera/engine-recipe';
import { compileCharacterAsset } from '@voxkera/voxel-core';
import { createCharacterAssetTemplate } from '@voxkera/voxel-babylon';
export const MAX_ASSET_BYTES = 1_000_000;
export async function loadAssetFamily(scene: Scene, bytes: Uint8Array, roles: { clips: string[]; sockets: string[] }, signal?: AbortSignal, stage?: (phase: string) => void) {
  if (bytes.byteLength > MAX_ASSET_BYTES) throw new Error('Asset exceeds 1 MB');
  signal?.throwIfAborted();
  const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array(bytes)))].map(v => v.toString(16).padStart(2, '0')).join('');
  signal?.throwIfAborted();
  if (scene.isDisposed) throw new Error('Asset load cancelled');
  stage?.('hashed');
  return buildAssetFamily(scene, bytes, roles, hash, stage);
}

function buildAssetFamily(scene: Scene, bytes: Uint8Array, roles: { clips: string[]; sockets: string[] }, hash: string, stage?: (phase: string) => void) {
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  stage?.('decoded');
  if (text.length > CHARACTER_LIMITS.jsonChars) throw new Error('Asset exceeds source ceiling');
  const loaded = loadCharacterRecipe(text); if (!loaded.ok) throw new Error(loaded.errors.map(e => `${e.path} [${e.code}]: ${e.message}`).join('\n'));
  for (const id of roles.clips) if (!loaded.recipe.clips.some(c => c.id === id)) throw new Error(`This game needs clip '${id}'`);
  for (const id of roles.sockets) if (!loaded.recipe.sockets.some(s => s.id === id)) throw new Error(`This game needs point '${id}'`);
  stage?.('validated');
  const compiled = compileCharacterAsset(loaded.recipe); if (!compiled.ok) throw new Error(compiled.errors.map(e => `${e.path}: ${e.message}`).join('\n'));
  stage?.('compiled');
  const template = createCharacterAssetTemplate(scene, compiled.asset);
  stage?.('template-created');
  return { hash, name: compiled.asset.recipe.id, partCount: compiled.asset.recipe.parts.length, template };
}
