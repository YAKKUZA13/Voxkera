import { Matrix, Quaternion, Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import type { ReadonlyCharacterPartPose, CompiledCharacterAsset } from '@voxkera/voxel-core';

type SourceRecipe = CompiledCharacterAsset['recipe'];
type Recipe = Pick<SourceRecipe, 'clips' | 'sockets'> & { parts: readonly Omit<SourceRecipe['parts'][number], 'shapes'>[] };
type PackedCharacterHandle = number & { readonly __packedCharacter: unique symbol };
export type { PackedCharacterHandle };

/** Bounded, allocation-free pose evaluation after construction. Matrices use Babylon layout. */
export function createPackedCharacterPoses(recipe: Recipe, capacity: number) {
  if (!Number.isInteger(capacity) || capacity < 1 || capacity * recipe.parts.length > 1_000_000) {
    throw new RangeError('Packed pose capacity exceeds the supported part slots');
  }
  const definitions = new Map(recipe.parts.map(part => [part.id, part]));
  const order: Recipe['parts'][number][] = [];
  const partIndex = new Map<string, number>();
  const visit = (part: Recipe['parts'][number]) => {
    if (partIndex.has(part.id)) return;
    if (part.parent) visit(definitions.get(part.parent)!);
    partIndex.set(part.id, order.length);
    order.push(part);
  };
  recipe.parts.forEach(visit);
  const parents = Int32Array.from(order, part => part.parent ? partIndex.get(part.parent)! : -1);
  const rests = order.map(part => {
    const parent = part.parent ? definitions.get(part.parent)!.pivot : [0, 0, 0];
    return part.pivot.map((value, i) => value - parent[i]!);
  });
  const sockets = new Map(recipe.sockets.map(socket => {
    const part = partIndex.get(socket.part)!;
    const pivot = order[part]!.pivot;
    return [socket.id, { part, local: Matrix.Translation(socket.position[0] - pivot[0],
      socket.position[1] - pivot[1], socket.position[2] - pivot[2]) }];
  }));
  const clips = new Map(structuredClone(recipe.clips).map(clip => {
    const tracks = new Map(clip.tracks.map(track => [partIndex.get(track.part), track]));
    return [clip.id, { ...clip, tracks }];
  }));

  const slots = capacity * order.length;
  const x = new Float32Array(slots), y = new Float32Array(slots), z = new Float32Array(slots);
  const pitch = new Float32Array(slots), yaw = new Float32Array(slots), roll = new Float32Array(slots);
  const dirty = new Uint8Array(slots);
  const changed = new Uint8Array(slots);
  const world = new Float32Array(slots * 16);
  const roots = new Float32Array(capacity * 16);
  const live = new Uint8Array(capacity);
  const generations = new Uint32Array(capacity);
  const free = new Uint32Array(capacity);
  for (let i = 0; i < capacity; i++) free[i] = capacity - i - 1;
  let freeCount = capacity;
  let highestSlot = 0;
  const local = new Matrix(), parent = new Matrix(), matrix = new Matrix();
  const rotation = new Quaternion(), translation = new Vector3(), scale = Vector3.One();
  const poseByPart: (ReadonlyCharacterPartPose | undefined)[] = new Array(order.length);

  function slotOf(handle: PackedCharacterHandle) {
    const slot = handle % capacity;
    if (!Number.isSafeInteger(handle) || handle < capacity || !live[slot] ||
      Math.floor(handle / capacity) !== generations[slot]) throw new RangeError('Stale packed character handle');
    return slot;
  }
  function setRootAt(slot: number, root: Readonly<Matrix>) {
    const offset = slot * 16;
    let updated = false;
    for (let component = 0; component < 16; component++) {
      const index = offset + component;
      const value = Math.fround(root.m[component]!);
      if (roots[index] === value) continue;
      roots[index] = value;
      updated = true;
    }
    if (updated) for (let part = 0; part < order.length; part++) {
      if (parents[part] === -1) dirty[part * capacity + slot] = 1;
    }
  }
  function spawn(root: Readonly<Matrix>): PackedCharacterHandle {
    if (freeCount === 0) throw new RangeError('Packed character store is full');
    const slot = free[freeCount - 1]!;
    const generation = (generations[slot]! + 1) >>> 0;
    if (generation === 0) throw new RangeError('Packed character handle generation overflow');
    freeCount--;
    generations[slot] = generation;
    live[slot] = 1;
    highestSlot = Math.max(highestSlot, slot + 1);
    setRootAt(slot, root);
    for (let part = 0; part < order.length; part++) {
      const index = part * capacity + slot;
      x[index] = y[index] = z[index] = pitch[index] = yaw[index] = roll[index] = 0;
      dirty[index] = 1;
    }
    return (generation * capacity + slot) as PackedCharacterHandle;
  }

  function writeLocal(index: number, tx: number, ty: number, tz: number, rx: number, ry: number, rz: number) {
    if (x[index] === tx && y[index] === ty && z[index] === tz &&
      pitch[index] === rx && yaw[index] === ry && roll[index] === rz) return;
    x[index] = tx; y[index] = ty; z[index] = tz;
    pitch[index] = rx; yaw[index] = ry; roll[index] = rz;
    dirty[index] = 1;
  }

  function applyPose(handle: PackedCharacterHandle, pose: readonly ReadonlyCharacterPartPose[]) {
    const slot = slotOf(handle);
    try {
      for (const entry of pose) {
        const index = partIndex.get(entry.part);
        if (index === undefined || poseByPart[index]) throw new RangeError('Pose parts must be known and unique');
        if (entry.translation.length !== 3 || entry.rotation.length !== 3 ||
          !entry.translation.every(Number.isFinite) || !entry.rotation.every(Number.isFinite)) {
          throw new RangeError('Pose transforms must be finite triples');
        }
        poseByPart[index] = entry;
      }
      for (let part = 0; part < order.length; part++) {
        const index = part * capacity + slot, entry = poseByPart[part];
        if (entry) {
          const [tx, ty, tz] = entry.translation, [rx, ry, rz] = entry.rotation;
          writeLocal(index, Math.fround(tx), Math.fround(ty), Math.fround(tz), Math.fround(rx), Math.fround(ry), Math.fround(rz));
        } else writeLocal(index, 0, 0, 0, 0, 0, 0);
      }
    } finally { poseByPart.fill(undefined); }
  }

  function sample(handle: PackedCharacterHandle, clipId: string | null, seconds = 0) {
    const slot = slotOf(handle);
    const clip = clipId === null ? undefined : clips.get(clipId);
    if (clipId !== null && !clip) throw new RangeError(`Unknown character clip: ${clipId}`);
    if (!Number.isFinite(seconds)) throw new RangeError('Animation time must be finite');
    const elapsed = Math.max(0, seconds);
    const time = clip ? clip.loop ? elapsed % clip.duration : Math.min(elapsed, clip.duration) : 0;
    for (let part = 0; part < order.length; part++) {
      let tx = 0, ty = 0, tz = 0, rx = 0, ry = 0, rz = 0;
      const track = clip?.tracks.get(part);
      if (track) {
        let before = track.keys[0]!, after = before;
        for (const key of track.keys) {
          after = key;
          if (key.time > time) break;
          before = key;
        }
        const weight = track.interpolation === 'step' || before.time === after.time ? 0
          : (time - before.time) / (after.time - before.time);
        tx = Math.fround(before.translation[0] + (after.translation[0] - before.translation[0]) * weight);
        ty = Math.fround(before.translation[1] + (after.translation[1] - before.translation[1]) * weight);
        tz = Math.fround(before.translation[2] + (after.translation[2] - before.translation[2]) * weight);
        rx = Math.fround(before.rotation[0] + (after.rotation[0] - before.rotation[0]) * weight);
        ry = Math.fround(before.rotation[1] + (after.rotation[1] - before.rotation[1]) * weight);
        rz = Math.fround(before.rotation[2] + (after.rotation[2] - before.rotation[2]) * weight);
      }
      writeLocal(part * capacity + slot, tx, ty, tz, rx, ry, rz);
    }
  }
  function updatePart(part: number, slot: number, parentChanged: boolean) {
    const index = part * capacity + slot, parentPart = parents[part]!;
    if (!dirty[index] && !parentChanged) return false;
    const rest = rests[part]!;
    translation.set(rest[0]! + x[index]!, rest[1]! + y[index]!, rest[2]! + z[index]!);
    Quaternion.RotationYawPitchRollToRef(yaw[index]!, pitch[index]!, roll[index]!, rotation);
    Matrix.ComposeToRef(scale, rotation, translation, local);
    if (parentPart === -1) Matrix.FromArrayToRef(roots, slot * 16, parent);
    else Matrix.FromArrayToRef(world, (parentPart * capacity + slot) * 16, parent);
    local.multiplyToRef(parent, matrix);
    matrix.copyToArray(world, index * 16);
    dirty[index] = 0;
    return true;
  }
  function flush() {
    let updated = 0;
    for (let part = 0; part < order.length; part++) {
      const parentPart = parents[part]!;
      for (let slot = 0; slot < highestSlot; slot++) {
        const index = part * capacity + slot, parentIndex = parentPart * capacity + slot;
        const didChange = Boolean(live[slot]) && updatePart(part, slot, parentPart >= 0 && changed[parentIndex] === 1);
        changed[index] = didChange ? 1 : 0;
        if (didChange) updated++;
      }
    }
    return updated;
  }
  function copyPartMatrix(handle: PackedCharacterHandle, part: number, target: Matrix) {
    if (!Number.isInteger(part) || part < 0 || part >= order.length) throw new RangeError('Unknown packed part');
    Matrix.FromArrayToRef(world, (part * capacity + slotOf(handle)) * 16, target);
  }
  return {
    spawn, sample, applyPose, flush, copyPartMatrix,
    update(handle: PackedCharacterHandle) {
      const slot = slotOf(handle);
      for (let part = 0; part < order.length; part++) {
        const index = part * capacity + slot, parentPart = parents[part]!;
        changed[index] = Number(updatePart(part, slot, parentPart >= 0 && changed[parentPart * capacity + slot] === 1));
      }
    },
    partIndex: (id: string) => partIndex.get(id),
    setRoot(handle: PackedCharacterHandle, root: Readonly<Matrix>) { setRootAt(slotOf(handle), root); },
    isPartDirty(handle: PackedCharacterHandle, part: number) {
      if (!Number.isInteger(part) || part < 0 || part >= order.length) throw new RangeError('Unknown packed part');
      return changed[part * capacity + slotOf(handle)] === 1;
    },
    copySocketMatrix(handle: PackedCharacterHandle, id: string, target: Matrix) {
      const socket = sockets.get(id);
      if (!socket) throw new RangeError(`Unknown character socket: ${id}`);
      copyPartMatrix(handle, socket.part, parent);
      socket.local.multiplyToRef(parent, target);
    },
    hasSocket: (id: string) => sockets.has(id),
    release(handle: PackedCharacterHandle) {
      const slot = slotOf(handle);
      live[slot] = 0;
      free[freeCount++] = slot;
      while (highestSlot > 0 && !live[highestSlot - 1]) highestSlot--;
    },
    get liveCount() { return capacity - freeCount; },
    get storageBytes() {
      return x.byteLength * 6 + dirty.byteLength + changed.byteLength + world.byteLength +
        roots.byteLength + live.byteLength + generations.byteLength + free.byteLength;
    },
  };
}
