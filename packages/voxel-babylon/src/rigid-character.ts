import {
  computeGreedyGeometry,
  type CompiledCharacterAsset,
  type GreedyGeometry,
  type PartNode,
  type Voxel,
} from '@voxkera/voxel-core';
import type { CharacterMaterialOverrides } from './character-types.js';

export interface RigidCharacterReport {
  materials?: import('./compact-materials.js').MaterialRangeReport;
  merged: { part: string; owner: string }[];
  skipped: {
    part: string;
    reason: 'root' | 'branch' | 'animated' | 'socket' | 'pivot' | 'empty' | 'overlap' | 'index-width' | 'transparent';
  }[];
}

export function requireOpaque(overrides: CharacterMaterialOverrides) {
  if (
    (overrides.all?.alpha ?? 1) !== 1 ||
    Object.values(overrides.palette ?? {}).some((value) => (value.alpha ?? 1) !== 1)
  )
    throw new Error('Rigid character groups require opaque materials');
}

// Validated recipe cells are integer centres in [-320,320] on each axis.
const key = (v: Voxel) => v.x + 641 * (v.y + 641 * v.z);

// Append independent greedy output, never remesh a union AABB. Meshing a
// union could both change baked AO and exceed the original sweep budget.
function append(target: GreedyGeometry, source: GreedyGeometry) {
  const offset = target.positions.length / 3;
  for (const k of ['positions', 'colors', 'normals'] as const)
    for (const value of source[k]) target[k].push(value);
  for (const index of source.indices) target.indices.push(index + offset);
  if (target.materialIds || source.materialIds) {
    target.materialIds ??= new Array((target.indices.length - source.indices.length) / 6).fill(0);
    for (let i = 0; i < source.indices.length / 6; i++)
      target.materialIds.push(source.materialIds?.[i] ?? 0);
  }
}

export function rigidPlan(asset: CompiledCharacterAsset, leaves: readonly string[]) {
  const { parts, sockets, clips } = asset.recipe;
  const ids = new Set(parts.map((p) => p.id));
  if (
    !Array.isArray(leaves) ||
    leaves.length > parts.length ||
    new Set(leaves).size !== leaves.length ||
    leaves.some((id) => !ids.has(id))
  )
    throw new Error('Expected unique, known rigid part ids');
  const requested = new Set(leaves);
  const animated = new Set(clips.flatMap((c) => c.tracks.map((t) => t.part)));
  const attached = new Set(sockets.map((s) => s.part));
  const report: RigidCharacterReport = { merged: [], skipped: [] };
  const removed = new Set<string>();
  const skip = (part: string, reason: RigidCharacterReport['skipped'][number]['reason']) =>
    report.skipped.push({ part, reason });
  if (requested.has(asset.character.root.name)) skip(asset.character.root.name, 'root');

  // The caller visits nodes in parent-first order. Rejected children stay
  // in the normal traversal, with their own transform and material ranges.
  function mesh(owner: PartNode) {
    const geo = owner.voxels.length ? computeGreedyGeometry(owner.voxels, false) : undefined;
    let occupied: Set<number> | undefined;
    for (const child of owner.children) {
      const id = child.name;
      if (!requested.has(id)) continue;
      if (child.children.length) {
        skip(id, 'branch');
        continue;
      }
      if (animated.has(id)) {
        skip(id, 'animated');
        continue;
      }
      if (attached.has(id)) {
        skip(id, 'socket');
        continue;
      }
      if (child.pivot.some((v, i) => owner.pivot[i] !== v)) {
        skip(id, 'pivot');
        continue;
      }
      if (!geo || !child.voxels.length) {
        skip(id, 'empty');
        continue;
      }
      occupied ??= new Set(owner.voxels.map(key));
      if (child.voxels.some((v) => occupied!.has(key(v)))) {
        skip(id, 'overlap');
        continue;
      }
      const next = computeGreedyGeometry(child.voxels, false);
      // Keep 16-bit groups. Reuse an overflowing child's mesh on its own visit.
      if ((geo.positions.length + next.positions.length) / 3 > 65535) {
        deferred.set(id, next);
        skip(id, 'index-width');
        continue;
      }
      append(geo, next);
      for (const v of child.voxels) occupied.add(key(v));
      removed.add(id);
      report.merged.push({ part: id, owner: owner.name });
    }
    return geo;
  }
  const deferred = new Map<string, GreedyGeometry>();
  return {
    report,
    removed,
    geometry(part: PartNode) {
      if (removed.has(part.name)) return;
      const cached = deferred.get(part.name);
      if (!cached) return mesh(part);
      deferred.delete(part.name);
      return cached;
    },
  };
}
