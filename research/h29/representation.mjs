import { VertexBuffer } from '@babylonjs/core/Buffers/buffer.js';
import { Ray } from '@babylonjs/core/Culling/ray.js';
import { BoundingInfo } from '@babylonjs/core/Culling/boundingInfo.js';
import { Matrix, Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { Mesh } from '@babylonjs/core/Meshes/mesh.js';
import { SubMesh } from '@babylonjs/core/Meshes/subMesh.js';
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData.js';
import '@babylonjs/core/Meshes/instancedMesh.js';
import '@babylonjs/core/Meshes/thinInstanceMesh.js';
import { collectRigMeshes, getCharacterTemplateFootprint } from '@voxkera/voxel-babylon';
import { biasCoplanarParts, packetBytes } from './assets.mjs';
import { caps } from './protocol.mjs';

function addMesh(scene, packet, material, updatable) {
  const mesh = new Mesh('h29-ready-packet', scene);
  const data = new VertexData();
  data.positions = packet.positions;
  data.normals = packet.normals;
  data.colors = packet.colors;
  data.indices = packet.indices;
  data.applyToMesh(mesh, updatable);
  mesh.hasVertexAlpha = false;
  mesh.useVertexColors = true;
  mesh.material = material;
  mesh.releaseSubMeshes();
  for (const range of packet.ranges) new SubMesh(range.material, 0, packet.vcount, range.start, range.count, mesh);
  return mesh;
}

function applyMatrix(node, matrices, row) {
  const offset = row * 16;
  node.position.set(matrices[offset + 12], matrices[offset + 13], matrices[offset + 14]);
  node.rotation.y = Math.atan2(-matrices[offset + 2], matrices[offset]);
  node.scaling.setAll(matrices[offset + 5]);
}

function worldBounds(mesh, rows, data) {
  const low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity];
  for (const row of rows) {
    const at = row * 4, radius = data.bounds[at + 3];
    for (let axis = 0; axis < 3; axis++) {
      low[axis] = Math.min(low[axis], data.bounds[at + axis] - radius);
      high[axis] = Math.max(high[axis], data.bounds[at + axis] + radius);
    }
  }
  mesh.doNotSyncBoundingInfo = true;
  mesh.setBoundingInfo(new BoundingInfo(Vector3.FromArray(low), Vector3.FromArray(high)));
  return { low, high };
}

function transformSlot(packet, matrices, row, positions, normals, slot) {
  const m = row * 16;
  const c = matrices[m], s = matrices[m + 8], scale = matrices[m + 5];
  const tx = matrices[m + 12], ty = matrices[m + 13], tz = matrices[m + 14];
  for (let i = 0; i < packet.positions.length; i += 3) {
    const j = slot * packet.positions.length + i;
    const x = packet.positions[i], y = packet.positions[i + 1], z = packet.positions[i + 2];
    positions[j] = c * x + s * z + tx;
    positions[j + 1] = scale * y + ty;
    positions[j + 2] = -s * x + c * z + tz;
    const nx = packet.normals[i], ny = packet.normals[i + 1], nz = packet.normals[i + 2];
    normals[j] = (c * nx + s * nz) / scale;
    normals[j + 1] = ny;
    normals[j + 2] = (-s * nx + c * nz) / scale;
  }
}

function mergedPacket(rows, data, assets, matrices) {
  const { base } = assets, count = rows.length, vcount = base.vcount * count;
  const positions = new Float32Array(base.positions.length * count), normals = new Float32Array(positions.length);
  const colors = new Float32Array(base.colors.length * count);
  const IndexArray = vcount > 65_535 ? Uint32Array : Uint16Array;
  const indices = new IndexArray(base.indices.length * count), owners = new Uint32Array(indices.length / 3);
  const ranges = [];
  let at = 0;
  for (const range of base.ranges) {
    const start = at;
    for (let slot = 0; slot < count; slot++) {
      for (let i = range.start; i < range.start + range.count; i++) indices[at++] = base.indices[i] + slot * base.vcount;
      owners.fill(data.idsByRow[rows[slot]], (at - range.count) / 3, at / 3);
    }
    ranges.push({ material: range.material, start, count: at - start });
  }
  for (const [slot, row] of rows.entries()) {
    transformSlot(assets.geometry(Math.floor(data.groupByRow[row] / data.materialCount)), matrices, row, positions, normals, slot);
    colors.set(base.colors, slot * base.colors.length);
  }
  return { positions, normals, colors, indices, owners, ranges, vcount };
}

function splitIntoGroups(data, rows, key) {
  const groups = new Map();
  for (const row of rows) {
    const tag = key(row, data.groupByRow[row], data.zoneByRow[row]);
    const members = groups.get(tag) ?? [];
    members.push(row);
    groups.set(tag, members);
  }
  return [...groups.values()];
}

function hybridGroups(data, rows) {
  const repeated = [], rare = [];
  for (const members of splitIntoGroups(data, rows, (_row, group, zone) => group + '/' + zone)) {
    if (members.length >= caps.hybridMinimumRepeat) repeated.push(members);
    else for (const row of members) rare.push(row);
  }
  return { repeated, rare };
}

/** Orthographic picking for partial GPU writes, using the retained mirrored position buffer. */
export function triangleDepth(x, y, xyz, ai, bi, ci) {
  const a = ai * 3, b = bi * 3, c = ci * 3;
  const abx = xyz[b] - xyz[a], aby = xyz[b + 1] - xyz[a + 1];
  const acx = xyz[c] - xyz[a], acy = xyz[c + 1] - xyz[a + 1];
  const denom = abx * acy - aby * acx;
  if (Math.abs(denom) < 1e-10) return Infinity;
  const dx = x - xyz[a], dy = y - xyz[a + 1];
  const u = (dx * acy - dy * acx) / denom, v = (abx * dy - aby * dx) / denom;
  if (u < -1e-6 || v < -1e-6 || u + v > 1 + 1e-6) return Infinity;
  return xyz[a + 2] + u * (xyz[b + 2] - xyz[a + 2]) + v * (xyz[c + 2] - xyz[a + 2]);
}

export function eligibility(variant, data, spec, base) {
  if (variant === 'stock' && data.geometryCount > 1) return 'stock-fixture-has-one-independent-procedural-source';
  if (variant === 'static-merge' && spec.update > 0) return 'static-batch-does-not-preserve-per-frame-transform-updates';
  const baseBytes = packetBytes(base) + base.indices.length * 2;
  const hybrid = variant === 'hybrid' ? hybridGroups(data, data.idsByRow.keys()) : null;
  const mergedRows = hybrid?.rare.length ?? (variant.endsWith('-merge') ? data.count : 0);
  const thinGroupCount = hybrid?.repeated.length ?? (variant === 'thin' ? Math.min(data.groupCount, data.count) : 0);
  const thinRows = hybrid ? data.count - mergedRows : variant === 'thin' ? data.count : 0;
  const sharedGeometryCount = ['mesh', 'instance'].includes(variant) ? data.geometryCount : 0;
  if ((mergedRows + thinGroupCount + sharedGeometryCount) * baseBytes > caps.logicalGeometryBytes) return 'logical-geometry-cap';
  const mirroredBytes = mergedRows * (baseBytes + base.indices.length * 4 / 3) + thinRows * 128;
  if (mirroredBytes > caps.stagingBytes) return 'staging-cap';
  const dirtyMergedRows = Math.min(Math.round(spec.update * data.count), mergedRows);
  const dirtyFrameBytes = dirtyMergedRows * (base.positions.byteLength + base.normals.byteLength) + (spec.update > 0 ? thinRows * 64 : 0);
  if (dirtyFrameBytes > caps.maxDirtyFrameBytes) return 'same-frame-dirty-range-cap';
  const instanceRows = variant === 'instance' ? data.count : thinRows;
  if (instanceRows * 64 > caps.instanceBytes) return 'instance-transform-cap';
  if (mirroredBytes + data.geometryCount * (base.positions.byteLength + base.normals.byteLength) > caps.stagingBytes) return 'ready-packet-staging-cap';
  return null;
}

export function createLayout(scene, variant, data, assets, matrices, dynamic = false) {
  const rows = [...data.idsByRow.keys()], meshes = [], actors = [], targets = new Map();
  const handles = new Array(data.count), customPick = [], thinCohorts = [];
  const memory = { logicalGeometryBytes: 0, logicalVertexBytes: 0, logicalIndexBytes: 0, logicalInstanceBytes: 0, stagingBytes: 0 };
  const make = (packet, material, updatable = false) => {
    const bytes = packetBytes(packet);
    memory.logicalGeometryBytes += bytes;
    memory.logicalVertexBytes += bytes - packet.indices.byteLength;
    memory.logicalIndexBytes += packet.indices.byteLength;
    const mesh = addMesh(scene, packet, material, updatable);
    meshes.push(mesh);
    return mesh;
  };
  const geometryId = row => Math.floor(data.groupByRow[row] / data.materialCount);
  const materialId = row => data.groupByRow[row] % data.materialCount;

  function addStock() {
    memory.logicalGeometryBytes = assets.templates.reduce((sum, template) => sum + getCharacterTemplateFootprint(template).geometryBytes, 0);
    memory.logicalIndexBytes = assets.nativeIndexBytes * assets.templates.length;
    memory.logicalVertexBytes = memory.logicalGeometryBytes - memory.logicalIndexBytes;
    for (const row of rows) {
      const actor = assets.templates[materialId(row)].instantiate();
      actors.push(actor);
      biasCoplanarParts(actor);
      for (const mesh of collectRigMeshes(actor.root)) {
        mesh.isPickable = true;
        targets.set(mesh, { id: data.idsByRow[row] });
      }
      handles[row] = { node: actor.root };
      applyMatrix(actor.root, matrices, row);
    }
  }

  function addMeshes(useInstances) {
    const masters = new Map(), cohorts = new Map();
    for (const row of rows) {
      const gid = geometryId(row), mid = materialId(row);
      if (!masters.has(gid)) {
        const packet = assets.geometry(gid), master = make(packet, assets.materials[0]);
        master.isVisible = master.isPickable = false;
        masters.set(gid, master);
      }
      const master = masters.get(gid), group = data.groupByRow[row];
      let target;
      if (useInstances) {
        if (!cohorts.has(group)) {
          const cohort = master.clone('h29-instancing-cohort', null, true);
          meshes.push(cohort);
          cohort.material = assets.materials[mid];
          cohorts.set(group, cohort);
        }
        target = cohorts.get(group).createInstance('h29-instance');
        memory.logicalInstanceBytes += 64;
      } else {
        target = master.clone('h29-shared-mesh', null, true);
        target.material = assets.materials[mid];
      }
      meshes.push(target);
      target.isVisible = target.isPickable = true;
      targets.set(target, { id: data.idsByRow[row] });
      handles[row] = { node: target };
      applyMatrix(target, matrices, row);
    }
  }

  function addThin(members) {
    const first = members[0], packet = assets.geometry(geometryId(first));
    const mesh = make(packet, assets.materials[materialId(first)]);
    const dense = new Float32Array(members.length * 16);
    const group = { kind: 'thin', mesh, dense };
    mesh.isPickable = mesh.thinInstanceEnablePicking = true;
    for (const [slot, row] of members.entries()) {
      dense.set(matrices.subarray(row * 16, row * 16 + 16), slot * 16);
      handles[row] = { group, slot };
    }
    mesh.thinInstanceSetBuffer('matrix', dense, 16, false);
    // Babylon stores the Matrix reference per slot when its native picking cache exists.
    group.pickingMatrices = dynamic ? mesh.thinInstanceGetWorldMatrices() : null;
    thinCohorts.push(mesh);
    worldBounds(mesh, members, data);
    targets.set(mesh, { ids: Uint32Array.from(members, row => data.idsByRow[row]) });
    memory.logicalInstanceBytes += dense.byteLength;
    memory.stagingBytes += dense.byteLength;
  }

  function addMerge(members, dynamic) {
    for (let start = 0; start < members.length; start += caps.batchActors) {
      const slice = members.slice(start, start + caps.batchActors), material = assets.materials[materialId(slice[0])];
      const packet = mergedPacket(slice, data, assets, matrices);
      const mesh = make(packet, material, dynamic), bounds = worldBounds(mesh, slice, data);
      const group = { kind: 'merge', mesh, packet, slice, bounds };
      memory.stagingBytes += packetBytes(packet) + packet.owners.byteLength;
      mesh.isPickable = !dynamic;
      if (!dynamic) targets.set(mesh, { owners: packet.owners });
      else customPick.push(group);
      slice.forEach((row, slot) => { handles[row] = { group, slot }; });
    }
  }

  if (variant === 'stock') addStock();
  else if (variant === 'mesh' || variant === 'instance') addMeshes(variant === 'instance');
  else if (variant === 'thin') splitIntoGroups(data, rows, (_row, group) => group).forEach(addThin);
  else if (variant === 'hybrid') {
    const { repeated, rare } = hybridGroups(data, rows);
    repeated.forEach(addThin);
    for (const members of splitIntoGroups(data, rare, (row, _group, zone) => materialId(row) + '/' + zone)) addMerge(members, dynamic);
  } else {
    for (const members of splitIntoGroups(data, rows, (row, _group, zone) => materialId(row) + '/' + zone)) {
      addMerge(members, variant === 'dynamic-merge');
    }
  }

  function update(changed) {
    const dirtyGroups = new Map();
    for (const row of changed) {
      const handle = handles[row];
      if (handle.node) applyMatrix(handle.node, matrices, row);
      else {
        const { group, slot } = handle;
        const dirty = dirtyGroups.get(group) ?? [];
        dirty.push(slot);
        dirtyGroups.set(group, dirty);
        if (group.kind === 'thin') {
          const matrix = group.pickingMatrices[slot];
          Matrix.FromArrayToRef(matrices, row * 16, matrix);
          group.mesh.thinInstanceSetMatrixAt(slot, matrix, false);
        } else {
          const packet = assets.geometry(geometryId(row));
          transformSlot(packet, matrices, row, group.packet.positions, group.packet.normals, slot);
        }
      }
    }
    let bytes = 0, writes = 0;
    for (const [group, dirty] of dirtyGroups) {
      const slots = dirty.sort((a, b) => a - b);
      const ranges = [];
      for (const slot of slots) {
        if (ranges.length && ranges.at(-1)[1] === slot) ranges.at(-1)[1]++;
        else ranges.push([slot, slot + 1]);
      }
      if (group.kind === 'thin' && ranges.length > caps.thinRanges) {
        group.mesh.thinInstanceBufferUpdated('matrix');
        bytes += group.dense.byteLength;
        writes++;
        continue;
      }
      for (const [from, to] of ranges) {
        if (group.kind === 'thin') {
          const payload = group.dense.subarray(from * 16, to * 16);
          group.mesh.thinInstancePartialBufferUpdate('matrix', payload, from * 16);
          bytes += payload.byteLength;
          writes++;
        } else {
          const stride = assets.base.positions.length, first = from * stride, end = to * stride;
          const vertices = group.packet.positions.subarray(first, end), normals = group.packet.normals.subarray(first, end);
          group.mesh.geometry.updateVerticesDataDirectly(VertexBuffer.PositionKind, vertices, first * 4, true);
          group.mesh.geometry.updateVerticesDataDirectly(VertexBuffer.NormalKind, normals, first * 4, true);
          bytes += vertices.byteLength + normals.byteLength;
          writes += 2;
        }
      }
    }
    return { bytes, writes };
  }

  function pick(x, y) {
    const ray = new Ray(new Vector3(x, y, -16), new Vector3(0, 0, 1), 32);
    const found = scene.pickWithRay(ray, mesh => targets.has(mesh));
    let best;
    if (found?.hit) {
      const target = targets.get(found.pickedMesh);
      const id = target.id ?? (target.ids ? target.ids[found.thinInstanceIndex] : target.owners[found.faceId]);
      if (id !== undefined) best = { id, z: found.pickedPoint.z };
    }
    for (const group of customPick) {
      const { low, high } = group.bounds;
      if (x < low[0] || x > high[0] || y < low[1] || y > high[1]) continue;
      const { packet } = group;
      for (let i = 0; i < packet.indices.length; i += 3) {
        const z = triangleDepth(x, y, packet.positions, packet.indices[i], packet.indices[i + 1], packet.indices[i + 2]);
        if (z >= -16 && z <= 16 && (!best || z < best.z)) best = { id: packet.owners[i / 3], z };
      }
    }
    return best ?? null;
  }

  return { update, pick, meshCount: meshes.length,
    get memory() {
      let nativeThinPickingMatrixBytes = 0;
      for (const mesh of thinCohorts) {
        // Read Babylon's allocated picking cache without populating it for the diagnostic.
        for (const matrix of mesh._thinInstanceDataStorage.worldMatrices ?? []) nativeThinPickingMatrixBytes += matrix.m.byteLength;
      }
      return { ...memory, nativeThinPickingMatrixBytes, stagingBytes: memory.stagingBytes + nativeThinPickingMatrixBytes };
    },
    dispose() {
      actors.forEach(actor => actor.dispose());
      meshes.reverse().forEach(mesh => {
        if (mesh instanceof Mesh && mesh.thinInstanceCount > 0) {
          const matrix = mesh.getVertexBuffer('world0').getWrapperBuffer();
          mesh.thinInstanceSetBuffer('matrix', null);
          // Babylon 7.54 holds four non-owning column views of the matrix buffer.
          for (let column = 1; column < 4; column++) matrix.dispose();
        }
        mesh.dispose(false, false);
      });
      actors.length = 0;
      meshes.length = 0;
      handles.length = 0;
      customPick.length = 0;
      thinCohorts.length = 0;
      targets.clear();
    } };
}

