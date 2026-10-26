import type { Scene } from '@babylonjs/core/scene.js';
import type { CompiledCharacterAsset } from '@voxkera/voxel-core';
import { createCharacterAssetTemplate } from './character-template.js';
export { createCharacterAssetTemplate } from './character-template.js';

/** Convenience instance. Use an explicit template when spawning a shared family. */
export function createCharacterAssetRig(scene: Scene, asset: CompiledCharacterAsset) {
  const template = createCharacterAssetTemplate(scene, asset);
  const instance = template.instantiate();
  template.dispose(); // deferred until its last live instance is released
  return instance;
}
