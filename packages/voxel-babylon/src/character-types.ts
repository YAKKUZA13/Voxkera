import type { TransformNode } from '@babylonjs/core/Meshes/transformNode.js';
import type { AbstractMesh } from '@babylonjs/core/Meshes/abstractMesh.js';
import type { CharacterAnimationEvent, ReadonlyCharacterPartPose, RGB } from '@voxkera/voxel-core';

export type CharacterVector = readonly [number, number, number];
export interface CharacterBounds { readonly min: CharacterVector; readonly max: CharacterVector }
/** Rest geometry, excluding the instance root's user-controlled transform. */
export interface CharacterGeometryMetadata {
  readonly sourceBounds: CharacterBounds;
  readonly localBounds: CharacterBounds;
  /** Dimensions in local world units. */
  readonly size: CharacterVector;
  /** Horizontal centre of the occupied bounds at their lowest point. */
  readonly ground: CharacterVector;
  readonly unitsPerVoxel: number;
}
export interface CharacterMaterialOverride {
  /** Multiplies the authored vertex albedo. */
  readonly tint?: RGB;
  readonly emissive?: RGB;
  readonly emissiveStrength?: number;
  readonly useEmissiveAsIllumination?: boolean;
  readonly alpha?: number;
}
export interface CharacterMaterialOverrides {
  readonly all?: CharacterMaterialOverride;
  readonly palette?: Readonly<Record<string, CharacterMaterialOverride>>;
}
export interface CharacterTemplateOptions {
  /** Defaults to height normalization, or none when unitsPerVoxel is supplied. */
  readonly normalization?: 'height' | 'none';
  /** Defaults to the legacy centred, height-normalized placement. */
  readonly origin?: 'center' | 'ground' | 'source';
  /** Positive height in local world units; incompatible with unitsPerVoxel/none. */
  readonly targetHeight?: number;
  /** Positive source-coordinate scale; incompatible with targetHeight/height. */
  readonly unitsPerVoxel?: number;
  readonly materials?: CharacterMaterialOverrides;
}
export interface CharacterInstantiateOptions {
  /** Isolated materials owned and released by this instance. Geometry stays shared. */
  readonly materials?: CharacterMaterialOverrides;
}
export interface CharacterInstance {
  readonly root: TransformNode;
  readonly parts: ReadonlyMap<string, TransformNode>;
  readonly sockets: ReadonlyMap<string, TransformNode>;
  readonly metadata: CharacterGeometryMetadata;
  resetPose(): void;
  play(id: string, options?: { fadeSeconds?: number; restart?: boolean }): void;
  advance(dt: number): CharacterAnimationEvent[];
  stop(): void;
  sampleClip(id: string, time: number): void;
  /** Applies a complete or sparse rest-relative pose; omitted parts reset to rest. */
  applyPose(pose: readonly ReadonlyCharacterPartPose[]): void;
  /** Replaces instance overrides against the current template surfaces. */
  setMaterialOverrides(overrides: CharacterMaterialOverrides): void;
  /** Releases owned surfaces and resumes sharing the template surfaces. */
  clearMaterialOverrides(): void;
  attach(socketId: string, child: TransformNode, modelScale?: number, anchor?: TransformNode): () => void;
  dispose(): void;
}
/** Shared materials and individually animated transforms for repeated character geometry. */
export interface SharedCharacterInstance extends Omit<CharacterInstance, 'setMaterialOverrides' | 'clearMaterialOverrides'> {
  readonly meshes: readonly AbstractMesh[];
  readonly instanced: boolean;
}
export interface CharacterTemplate {
  readonly metadata: CharacterGeometryMetadata;
  readonly paletteIds: readonly string[];
  readonly liveInstances: number;
  readonly geometryCount: number;
  /** Replaces shared overrides; existing isolated instances are unchanged. */
  setMaterialOverrides(overrides: CharacterMaterialOverrides): void;
  instantiate(options?: CharacterInstantiateOptions): CharacterInstance;
  /** Uses native instance meshes for opaque shared materials where the backend supports them. */
  instantiateShared(): SharedCharacterInstance;
  /** Closes spawning; geometry/shared surfaces survive until all instances close. */
  dispose(): void;
}
