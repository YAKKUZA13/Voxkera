import assert from 'node:assert/strict';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { sampleCharacterClip } from '@voxkera/voxel-core';

const blade = 'blade-dawn',
  plate = 'blade-dawn-plate1',
  tip = 'reaper-dawn';
function neighbours(p) {
  return p.flatMap((_, i) => [-1, 1].map((step) => p.map((x, j) => (i === j ? x + step : x))));
}
function components(points) {
  const pending = new Map(points.map((p) => [String(p), p])),
    groups = [];
  while (pending.size) {
    const queue = [pending.values().next().value];
    pending.delete(String(queue[0]));
    for (const p of queue)
      for (const q of neighbours(p)) if (pending.delete(String(q))) queue.push(q);
    groups.push(queue);
  }
  return groups;
}
export function inspectBlade(asset) {
  const voxels = new Map();
  function visit(node) {
    if (node.name === blade || node.name === plate)
      voxels.set(
        node.name,
        node.voxels.map((v) => [v.x, v.y, v.z]),
      );
    node.children?.forEach(visit);
  }
  visit(asset.character.root);
  const socket = asset.recipe.sockets.find((s) => s.id === tip);
  assert.equal(socket.part, blade);
  assert.equal(asset.recipe.parts.find((p) => p.id === plate).parent, blade);
  const parent = voxels.get(blade),
    child = voxels.get(plate),
    childKeys = new Set(child.map(String));
  const atTip = components(child).find((group) =>
    group.some((p) => String(p) === String(socket.position)),
  );
  assert(atTip, 'Missing terminal voxel at reaper-dawn');
  const faces = [];
  let tipFaces = 0;
  for (const p of parent)
    for (const q of neighbours(p))
      if (childKeys.has(String(q))) {
        faces.push(p.map((x, i) => (x + q[i]) / 2));
        if (atTip.some((v) => String(v) === String(q))) tipFaces++;
      }
  return {
    faces,
    point: socket.position,
    summary: {
      bladeCells: parent.length,
      bladeComponents: components(parent).length,
      plateCells: child.length,
      tipGroup: atTip.length,
      combinedComponents: components([...parent, ...child]).length,
      overlap: parent.filter((p) => childKeys.has(String(p))).length,
      contacts: faces.length,
      tipFaces,
    },
  };
}

// Compare the same material boundary in two independent mesh coordinate systems.
export function sampleContacts(asset, rig, baseline) {
  const { faces, point, summary } = inspectBlade(asset);
  assert.equal(summary.overlap, 0);
  assert.equal(summary.bladeComponents, 1);
  assert.equal(summary.combinedComponents, baseline ? 1 : 2);
  assert(
    summary.contacts > summary.tipFaces &&
      (baseline ? summary.tipFaces > 0 : summary.tipFaces === 0),
  );
  const meshes = new Map(rig.root.getChildMeshes().map((m) => [m.parent.name, m]));
  const sockets = [];
  let maxGap = 0,
    maxTipError = 0,
    maxSocketError = 0;
  for (const clip of asset.recipe.clips)
    for (let i = 0; i <= 12; i++) {
      rig.applyPose(sampleCharacterClip(clip, (clip.duration * i) / 12));
      const a = meshes.get(blade).computeWorldMatrix(true),
        b = meshes.get(plate).computeWorldMatrix(true);
      for (const face of faces) {
        const p = Vector3.FromArray(face);
        maxGap = Math.max(
          maxGap,
          Vector3.Distance(Vector3.TransformCoordinates(p, a), Vector3.TransformCoordinates(p, b)),
        );
      }
      const pose = {};
      for (const [id, node] of rig.sockets) {
        pose[id] = node.computeWorldMatrix(true).getTranslation();
        if (baseline)
          maxSocketError = Math.max(
            maxSocketError,
            Vector3.Distance(pose[id], baseline[sockets.length][id]),
          );
      }
      assert.equal(Object.keys(pose).length, 10);
      maxTipError = Math.max(
        maxTipError,
        Vector3.Distance(pose[tip], Vector3.TransformCoordinates(Vector3.FromArray(point), b)),
      );
      sockets.push(pose);
    }
  assert(sockets.some((s) => Vector3.Distance(s[tip], sockets[0][tip]) > 0.01));
  assert(
    Math.max(maxGap, maxTipError, maxSocketError) < 1e-5,
    JSON.stringify({ maxGap, maxTipError, maxSocketError }),
  );
  return {
    sockets,
    report: { ...summary, poses: sockets.length, maxGap, maxTipError, maxSocketError },
  };
}
