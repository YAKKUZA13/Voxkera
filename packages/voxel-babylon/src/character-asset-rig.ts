import type { Scene } from '@babylonjs/core/scene.js';
import type { CompiledCharacterAsset } from '@voxkera/voxel-core';
import { createCharacterAssetTemplate } from './character-template.js';
import type { CharacterInstance, CharacterTemplateOptions } from './character-types.js';
export type { RigidCharacterReport } from './rigid-character.js';
export type { CharacterLodOptions, CharacterLodTemplate, CharacterLodInstance, CharacterLodReport } from './character-lod.js';
export { createCharacterLodTemplate, createRigidCharacterTemplate, createCharacterAssetTemplate, getCharacterTemplateFootprint, type CharacterTemplateFootprint } from './character-template.js';
export type { CharacterBounds, CharacterGeometryMetadata, CharacterInstance, CharacterInstantiateOptions, CharacterMaterialOverride, CharacterMaterialOverrides, CharacterTemplate, CharacterTemplateOptions, CharacterVector, SharedCharacterInstance } from './character-types.js';

/** Convenience instance. Use an explicit template when spawning a shared family. */
export function createCharacterAssetRig(scene: Scene, asset: CompiledCharacterAsset, options?: CharacterTemplateOptions): CharacterInstance {
  const template = createCharacterAssetTemplate(scene, asset, options);
  const instance = template.instantiate();
  template.dispose(); // deferred until its last live instance is released
  return instance;
}
