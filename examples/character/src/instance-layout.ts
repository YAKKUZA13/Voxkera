import { Ray } from '@babylonjs/core/Culling/ray.js';
import { Matrix, Quaternion, Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import type { Plane } from '@babylonjs/core/Maths/math.plane.js';
import type { AbstractMesh } from '@babylonjs/core/Meshes/abstractMesh.js';
import type { Mesh } from '@babylonjs/core/Meshes/mesh.js';
import { SubMesh } from '@babylonjs/core/Meshes/subMesh.js';
import type { MultiMaterial } from '@babylonjs/core/Materials/multiMaterial.js';
import type { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial.js';
import '@babylonjs/core/Meshes/instancedMesh.js';
import '@babylonjs/core/Meshes/thinInstanceMesh.js';
import type { Scene } from '@babylonjs/core/scene.js';
import { collectRigMeshes, createCharacterAssetTemplate, createPackedCharacterPoses, sampleCharacterClip, type CharacterMaterialOverrides,
  type CompiledCharacterAsset } from '@voxkera/voxel-babylon';
import { modelFingerprint, modelGeometryStats } from './model-geometry-stats.js';
import { createPoseBuffer } from './pose-buffer.js';

export type InstanceBackend = 'mesh' | 'instance' | 'thin';
export type PoseUpdates = 'full' | 'dirty' | 'visible';
type PoseFrame = { sparse?: boolean; moving?: boolean; planes?: readonly Plane[] };
type Target = { actor: number; part: string } | { actors: number[]; part: string };
const unit = Vector3.One();
const emptyPose = new Map<string, never>();

/**
 * All three representations consume the same part world matrices. Source geometry
 * and material cohorts come from real character templates, including palette
 * overrides. Individual meshes share their source geometry just like game clones.
 */
export function createInstanceLayout(scene: Scene, asset: CompiledCharacterAsset, mode: InstanceBackend,
  positions: readonly Vector3[], splitPalette: boolean, updates: PoseUpdates = 'full', packed = false,
  bounds?: 'corners' | 'affine') {
  if (packed && (mode !== 'thin' || updates !== 'dirty')) throw new Error('Packed poses require dirty thin instances');
  const template = createCharacterAssetTemplate(scene, asset);
  const recipe = asset.recipe;
  const alternatives: CharacterMaterialOverrides = { palette: { [recipe.palette[0].id]: { tint: [.34, .70, 1], emissive: [.20, .06, .02],
    emissiveStrength: .45, useEmissiveAsIllumination: true } } };
  const sourceActors = [template.instantiate(), ...(splitPalette ? [template.instantiate({ materials: alternatives })] : [])];
  const targetMeshes = new Map<AbstractMesh, Target>();
  const sources = sourceActors.map(actor => new Map(collectRigMeshes(actor.root).map(mesh => {
    const part = mesh.parent!.name;
    const source = mesh.clone(part + ':source', null, true)!;
    source.parent = null;
    source.position.setAll(0);
    source.isPickable = false;
    source.isVisible = mode === 'thin';
    mesh.setEnabled(false);
    return [part, source];
  })));
  const definitions = new Map(recipe.parts.map(part => [part.id, part]));
  // Parents may follow children in the source recipe.
  const order: typeof recipe.parts = [];
  function addPart(part: (typeof recipe.parts)[number]) {
    order.push(part);
    recipe.parts.filter(child => child.parent === part.id).forEach(addPart);
  }
  addPart(recipe.parts.find(part => !part.parent)!);
  const normalized = template.metadata;
  const scale = normalized.unitsPerVoxel;
  const center = Vector3.FromArray(normalized.sourceBounds.min).add(Vector3.FromArray(normalized.sourceBounds.max)).scale(-.5 * scale);
  const groups = sources.map((_, group) => positions.flatMap((_, actor) => actor % sources.length === group ? [actor] : []));
  const poseStore = packed ? createPackedCharacterPoses(recipe, positions.length) : undefined;
  const parts = order.map(({ id, parent, pivot }, ordinal) => {
    const rest = Vector3.FromArray(pivot);
    if (parent) rest.subtractInPlace(Vector3.FromArray(definitions.get(parent)!.pivot));
    return { id, parent, rest, depthBias: ordinal * .00001,
      fromPivot: Matrix.Translation(-pivot[0], -pivot[1], -pivot[2]),
      ordinal: poseStore?.partIndex(id) };
  });
  const actors = positions.map((position, actor) => {
    const group = actor % sources.length;
    const cohort = sources[group];
    const normalization = Matrix.Scaling(scale, scale, scale);
    normalization.setTranslation(position.add(center));
    const handle = poseStore?.spawn(normalization);
    const bones = poseStore ? undefined : new Map(parts.map(part => {
      const { id } = part;
      const source = cohort.get(id);
      let visual: AbstractMesh | undefined;
      if (source && mode !== 'thin') {
        visual = mode === 'instance' ? source.createInstance(`${actor}:${id}`) : source.clone(`${actor}:${id}`, null, true)!;
        visual.isVisible = visual.isPickable = true;
        targetMeshes.set(visual, { actor, part: id });
      }
      return [id, { ...part, source, visual, world: new Matrix(), rendered: new Matrix(),
        sent: source && mode === 'thin' && updates !== 'full' ? new Matrix() : undefined }];
    }));
    return { position, normalization, bones, handle, group, index: Math.floor(actor / sources.length),
      phase: actor * .017, dx: 0, dy: 0 };
  });
  const batches = new Map<Mesh, ReturnType<typeof createPoseBuffer>>();
  if (mode === 'thin') {
    sources.forEach((source, i) => {
      for (const [part, mesh] of source) {
        // Babylon 7.54 stores the matrix attributes on Geometry. Two palette
        // cohorts must not overwrite those attributes on the same buffers.
        const ranges = mesh.subMeshes.map(range =>
          [range.materialIndex, range.verticesStart, range.verticesCount, range.indexStart, range.indexCount] as const);
        mesh.makeGeometryUnique();
        mesh.releaseSubMeshes();
        for (const range of ranges) new SubMesh(...range, mesh);
        mesh.doNotSyncBoundingInfo = true;
        mesh.isPickable = mesh.thinInstanceEnablePicking = true;
        batches.set(mesh, createPoseBuffer(mesh, groups[i].length, bounds));
        targetMeshes.set(mesh, { actors: groups[i], part });
      }
    });
  }
  const socketMatrices = recipe.sockets.map(socket => ({
    ...socket, local: Matrix.Translation(...socket.position.map((value, i) => value - definitions.get(socket.part)!.pivot[i]) as [number, number, number]),
  }));
  const local = new Matrix(), rotation = new Quaternion(), translation = new Vector3();
  const packedWorld = new Matrix(), packedRendered = new Matrix();
  const packedVisuals = sources.map(source => parts.flatMap(part => {
    const mesh = source.get(part.id);
    return mesh ? [{ ...part, buffer: batches.get(mesh)! }] : [];
  }));
  const clip = recipe.clips.reduce<(typeof recipe.clips)[number] | undefined>(
    (best, item) => !best || item.tracks.length > best.tracks.length ? item : best, undefined);
  const motionRadius = (() => {
    const path = new Map<string, number>();
    let longest = 0;
    for (const [i, { id, parent, pivot }] of order.entries()) {
      const shift = clip?.tracks.find(track => track.part === id)?.keys.reduce((maximum, key) =>
        Math.max(maximum, Math.hypot(...key.translation)), 0) ?? 0;
      const chain = (parent ? path.get(parent)! : 0) + parts[i].rest.length() + shift;
      path.set(id, chain);
      const box = sources[0].get(id)?.getBoundingInfo().boundingBox;
      if (!box) continue;
      const low = box.minimum.asArray(), high = box.maximum.asArray();
      const farthest = Math.hypot(...pivot.map((value, i) => Math.max(Math.abs(low[i] - value), Math.abs(high[i] - value))));
      longest = Math.max(longest, chain + farthest);
    }
    // Bounds cover all rotations and interpolated translations in the sampled clip, including a stale GPU pose.
    return center.length() + longest * scale + .001 + order.length * .00001;
  })();
  const clipTime = (seconds: number, index: number, sparse: boolean) =>
    (sparse && index >= Math.max(1, Math.ceil(actors.length / 8)) ? .317 : seconds) + actors[index].phase;
  const inside = (position: Vector3, planes: readonly Plane[]) => planes.every(plane => plane.dotCoordinate(position) >= -motionRadius);

  function pose(seconds: number | null, frame: PoseFrame = {}) {
    const workAt = performance.now();
    if (frame.moving) for (const actor of actors) {
      const phase = (seconds ?? 0) * 2 + actor.phase;
      actor.dx = Math.sin(phase) * .17;
      actor.dy = Math.cos(phase) * .09;
      actor.normalization.setTranslationFromFloats(actor.position.x + center.x + actor.dx,
        actor.position.y + center.y + actor.dy, actor.position.z + center.z);
      if (poseStore) poseStore.setRoot(actor.handle!, actor.normalization);
    }
    if (poseStore) {
      for (const [index, actor] of actors.entries()) {
        poseStore.sample(actor.handle!, seconds === null ? null : clip?.id ?? null,
          seconds === null ? 0 : clipTime(seconds, index, !!frame.sparse));
      }
      poseStore.flush();
    } else for (const [index, actor] of actors.entries()) {
      const sampled = seconds === null || !clip ? emptyPose
        : new Map(sampleCharacterClip(clip, clipTime(seconds, index, !!frame.sparse)).map(track => [track.part, track]));
      for (const [id, bone] of actor.bones!) {
        const track = sampled.get(id);
        translation.copyFrom(bone.rest);
        if (track) translation.addInPlaceFromFloats(...track.translation);
        const [pitch, yaw, roll] = track?.rotation ?? [0, 0, 0];
        Quaternion.RotationYawPitchRollToRef(yaw, pitch, roll, rotation);
        Matrix.ComposeToRef(unit, rotation, translation, local);
        local.multiplyToRef(bone.parent ? actor.bones!.get(bone.parent)!.world : actor.normalization, bone.world);
      }
    }
    const posedAt = performance.now();
    let skippedActors = 0, skippedSlots = 0;
    if (poseStore) for (const actor of actors) {
      for (const part of packedVisuals[actor.group]) {
        if (!poseStore.isPartDirty(actor.handle!, part.ordinal!)) continue;
        poseStore.copyPartMatrix(actor.handle!, part.ordinal!, packedWorld);
        part.fromPivot.multiplyToRef(packedWorld, packedRendered);
        packedRendered.addTranslationFromFloats(0, 0, part.depthBias);
        part.buffer.writePacked(actor.index, packedRendered);
      }
    } else for (const actor of actors) {
      if (updates === 'visible' && frame.planes && !inside(actor.position, frame.planes)) {
        skippedActors++;
        for (const bone of actor.bones!.values()) if (bone.source) skippedSlots++;
        continue;
      }
      for (const bone of actor.bones!.values()) {
        if (!bone.source) continue;
        bone.fromPivot.multiplyToRef(bone.world, bone.rendered);
        // Resolve coplanar voxels consistently across draw order and batching.
        bone.rendered.addTranslationFromFloats(0, 0, bone.depthBias);
        if (bone.visual) bone.visual.freezeWorldMatrix(bone.rendered);
        else batches.get(bone.source)!.write(actor.index, bone.rendered, bone.sent);
      }
    }
    let updatedSlots = 0, uploadCalls = 0, matrixBytes = 0, boundsMs = 0, cornerScans = 0;
    for (const batch of batches.values()) {
      const result = batch.flush(updates === 'full');
      updatedSlots += result.slots; uploadCalls += result.writes; matrixBytes += result.matrixBytes;
      boundsMs += result.boundsMs; cornerScans += result.cornerScans;
    }
    return { poseMs: posedAt - workAt, applyMs: performance.now() - posedAt, updatedSlots, skippedActors, skippedSlots,
      uploadCalls, matrixBytes, ...(bounds && { boundsMs, cornerScans }) };
  }

  function pick(singleActor?: number) {
    if (poseStore) for (const batch of batches.values()) batch.pickingMatrices();
    const result = [];
    for (let actor = 0; actor < actors.length; actor++) {
      if (singleActor !== undefined && actor !== singleActor) continue;
      const { position, dx, dy: motionY } = actors[actor];
      // Vertical sweep through projected centers avoids selecting only one part.
      for (const dy of [0, -.18, .18]) {
        const hit = scene.pickWithRay(new Ray(new Vector3(position.x + dx + .0071, position.y + motionY + dy + .0113, 5), new Vector3(0, 0, -1), 10),
          mesh => targetMeshes.has(mesh));
        if (!hit?.hit || !hit.pickedMesh) { result.push(null); continue; }
        const id = targetMeshes.get(hit.pickedMesh)!;
        result.push({ actor: 'actors' in id ? id.actors[hit.thinInstanceIndex] : id.actor, part: id.part, distance: hit.distance });
      }
    }
    return result;
  }

  function poseError(seconds: number | null) {
    pose(seconds);
    return currentPoseError(seconds, 0);
  }

  function currentPoseError(seconds: number | null, index: number, sparse = false) {
    const oracle = sourceActors[0];
    const actor = actors[index];
    oracle.root.position.copyFrom(actor.position);
    oracle.root.position.addInPlaceFromFloats(actor.dx, actor.dy, 0);
    if (seconds === null || !clip) oracle.resetPose();
    else oracle.sampleClip(clip.id, clipTime(seconds, index, sparse));
    let error = 0;
    const compare = (actual: Matrix, expected: Matrix) => {
      for (let i = 0; i < 16; i++) error = Math.max(error, Math.abs(actual.m[i] - expected.m[i]));
    };
    for (const [id, node] of oracle.parts) {
      if (poseStore) poseStore.copyPartMatrix(actor.handle!, poseStore.partIndex(id)!, packedWorld);
      compare(actor.bones?.get(id)!.world ?? packedWorld, node.computeWorldMatrix(true));
    }
    for (const socket of socketMatrices) {
      if (poseStore) poseStore.copySocketMatrix(actor.handle!, socket.id, packedWorld);
      else socket.local.multiplyToRef(actor.bones!.get(socket.part)!.world, packedWorld);
      compare(packedWorld, oracle.sockets.get(socket.id)!.computeWorldMatrix(true));
    }
    for (const mesh of collectRigMeshes(oracle.root)) {
      const id = mesh.parent!.name;
      const bone = actor.bones?.get(id);
      const source = sources[actor.group].get(id)!;
      const rendered = bone?.visual?.getWorldMatrix() ??
        (poseStore ? batches.get(source)!.pickingMatrices() : source.thinInstanceGetWorldMatrices())[actor.index];
      const depthBias = bone?.depthBias ?? parts.find(part => part.id === id)!.depthBias;
      compare(rendered, mesh.computeWorldMatrix(true).clone().addTranslationFromFloats(0, 0, depthBias));
    }
    return error;
  }

  return {
    pose, pick, poseError, currentPoseError,
    visibleActors: (planes: readonly Plane[]) => actors.flatMap((actor, index) => inside(actor.position, planes) ? [index] : []),
    verifyMatrices: (gl: WebGL2RenderingContext) => [...batches.values()].reduce((slots, batch) => slots + batch.verify(gl), 0),
    proof: async () => ({
      fingerprints: await Promise.all(sourceActors.map(actor => modelFingerprint(collectRigMeshes(actor.root)))),
      materialCohorts: sources.map(group => ((group.values().next().value!.material as MultiMaterial).subMaterials as StandardMaterial[])
        .map(material => ({ color: material.diffuseColor.asArray(), emission: material.emissiveColor.asArray(), alpha: material.alpha }))),
      palette: template.paletteIds, clip: clip?.id,
    }),
    stats: () => ({ ...modelGeometryStats(collectRigMeshes(sourceActors[0].root)), visualObjects: targetMeshes.size,
      thinSlots: [...batches.keys()].reduce((n, mesh) => n + mesh.thinInstanceCount, 0), motionRadius,
      matrixBytes: [...batches.keys()].reduce((n, mesh) => n + mesh.thinInstanceCount * 64, 0),
      poseStorageBytes: poseStore?.storageBytes }),
    dispose() {
      for (const mesh of batches.keys()) {
        const matrix = mesh.getVertexBuffer('world0')!.getWrapperBuffer();
        mesh.thinInstanceSetBuffer('matrix', null);
        // Babylon 7.54 retains the same Buffer for four non-owning Geometry views.
        // Clearing the thin matrix drops its first reference only.
        for (let column = 1; column < 4; column++) matrix.dispose();
      }
      if (mode !== 'thin') for (const mesh of targetMeshes.keys()) mesh.dispose(false, false);
      for (const group of sources) for (const mesh of group.values()) mesh.dispose(false, false);
      sourceActors.forEach(actor => actor.dispose());
      template.dispose();
    },
  };
}
