import { makeNative } from './native.mjs';
import { makeBabylon } from './babylon.mjs';
import { makeChunks } from './visibility.mjs';
import { Matrix } from '@babylonjs/core/Maths/math.vector.js';
import { createCpuArticulation, snapshotArticulation } from './articulation.mjs';

/** @typedef {import('@voxkera/engine-scene').RenderBackend} RenderBackend */
/** @typedef {import('@voxkera/engine-scene').RenderWorldPacket} RenderWorldPacket */

function worlds(packet, distance) {
  const { instances } = packet;
  const rows = instances.ids.length;
  const groups = instances.groups.map(group => ({ ...group }));
  if (!rows || !groups.length || instances.matrices.length !== rows * 16 ||
    instances.bounds.length !== rows * 4 || instances.live.length !== rows ||
    instances.groupByRow.length !== rows || new Set(instances.ids).size !== rows) {
    throw new RangeError('Invalid renderer instance table');
  }
  let start = 0;
  for (const [index, group] of groups.entries()) {
    if (group.id !== index || group.start !== start || !Number.isSafeInteger(group.count) || group.count < 0 ||
      start + group.count > rows || instances.groupByRow.subarray(start, start + group.count).some(id => id !== group.id)) {
      throw new RangeError('Invalid renderer group range');
    }
    start += group.count;
  }
  if (start !== rows || instances.matrices.some(value => !Number.isFinite(value)) ||
    instances.bounds.some((value, i) => !Number.isFinite(value) || (i % 4 === 3 && value < 0))) {
    throw new RangeError('Invalid renderer transforms or culling bounds');
  }
  const base = {
    ids: instances.ids.slice(), bounds: instances.bounds.slice(), matrices: instances.matrices.slice(),
    live: instances.live.slice(), groupByRow: instances.groupByRow.slice(),
    groups, span: 0,
  };
  base.chunks = makeChunks(base);
  const lodGroups = groups.map(group => ({ ...group }));
  let visibleSlots = rows;
  if (distance) for (const group of lodGroups.slice()) {
    if (!group.count || group.distantGeometryId === undefined) continue;
    group.distantGroup = lodGroups.length;
    lodGroups.push({ id: group.distantGroup, geometryId: group.distantGeometryId, materialId: group.materialId,
      start: visibleSlots, count: 0, capacity: group.count });
    visibleSlots += group.count;
  }
  const articulation = snapshotArticulation(instances.articulation, rows);
  const native = { ...base, groups: lodGroups, visibleSlots, articulation };
  const fallback = { ...base, matrices: base.matrices.slice() };
  return { base, native, fallback };
}

function terrainEdits(chunks, resident) {
  const unique = new Set(), edits = [];
  for (const chunk of chunks) {
    if (!Number.isSafeInteger(chunk.id) || unique.has(chunk.id) || !Number.isInteger(chunk.revision) ||
      chunk.revision < 0 || chunk.revision > 0xffffffff || ![16, 32, 64].includes(chunk.side) ||
      chunk.origin.length !== 3 || !chunk.origin.every(Number.isSafeInteger) ||
      !(chunk.halo instanceof Uint8Array) || chunk.halo.length !== (chunk.side + 2) ** 3 ||
      chunk.halo.some(materialId => materialId > 3)) {
      throw new RangeError('Invalid native terrain chunk or material');
    }
    unique.add(chunk.id);
    const previous = resident.get(chunk.id);
    if (previous && previous.revision >= chunk.revision) continue;
    edits.push({ ...chunk, origin: [...chunk.origin], halo: chunk.halo.slice() });
  }
  return edits;
}

/**
 * Experimental scene adapter over the H25 resident renderer and Babylon fallback.
 * @param {HTMLCanvasElement} initialCanvas
 * @param {RenderWorldPacket} packet
 * @param {{motionAmplitude?: number, lodDistance?: number, audit?: boolean, compactGeometry?: boolean}} options
 * @returns {Promise<RenderBackend & {
 *   readonly fallbackReason: string | null;
 *   readonly geometryBytes?: {vertices: number, indices: number};
 *   audit(command: import('@voxkera/engine-scene').RenderFrameCommand): Promise<unknown>;
 *   simulateLoss(): void;
 * }>}
 */
export async function createSceneRenderer(initialCanvas, packet, options = {}) {
  const { motionAmplitude = 0, lodDistance = 0, audit = false, compactGeometry = true } = options;
  for (const value of [motionAmplitude, lodDistance]) {
    if (!Number.isFinite(value) || value < 0) throw new RangeError('Invalid render option');
  }
  const { base, native, fallback } = worlds(packet, lodDistance);
  const pose = native.articulation ? createCpuArticulation(base.matrices, native.articulation) : undefined;
  const poseMatrix = pose && new Matrix();
  const terrain = new Map();
  const initialTerrain = terrainEdits(packet.terrain ?? [], terrain);
  initialTerrain.forEach(chunk => terrain.set(chunk.id, chunk));
  function material(id) {
    const rgba = packet.material(id).rgba;
    if (rgba.length !== 4 || rgba[3] !== 1 || rgba.some(value => value < 0 || value > 1 || !Number.isFinite(value))) {
      throw new RangeError('Renderer supports finite opaque material colors');
    }
    return rgba;
  }
  let canvas = initialCanvas;
  let active, kind = 'webgpu', fallbackReason = null, disposed = false;
  let drawing = false;
  const fences = [];
  let lostResolve;
  const lost = new Promise(resolve => { lostResolve = resolve; });
  const ensureLive = () => {
    if (disposed) throw new DOMException('Renderer was disposed', 'AbortError');
  };
  function degrade(reason) {
    ensureLive();
    fallbackReason = reason;
    active?.close();
    active = undefined;
    fences.length = 0;
    const replacement = canvas.cloneNode(false);
    canvas.replaceWith(replacement);
    canvas = replacement;
    kind = 'webgl2';
    const renderer = makeBabylon(canvas, fallback, packet.geometry, material);
    if (renderer.outcome !== 'ready') throw new Error(renderer.reason);
    try { renderer.stageTerrain([...terrain.values()]); }
    catch (error) { renderer.close(); throw error; }
    active = renderer;
    canvas.addEventListener('webglcontextlost', () => lostResolve({ reason: 'webgl-context-lost' }), { once: true });
  }
  try {
    const renderer = await makeNative(canvas, native, 'resident', {
      geometry: packet.geometry, material, lodDistance, audit, compactGeometry,
      gpuMotion: motionAmplitude || pose ? { amplitude: motionAmplitude } : undefined,
      terrain: packet.terrain ? initialTerrain : undefined,
    });
    if (renderer.outcome !== 'ready') degrade(renderer.reason);
    else {
      active = renderer;
      renderer.lost.then(info => {
        if (disposed || active !== renderer) return;
        try { degrade(info.reason); }
        catch { lostResolve({ reason: info.reason }); }
      });
    }
  } catch (error) {
    if (kind === 'webgl2') throw error;
    degrade(String(error));
  }
  async function frame(command, diagnostic) {
    ensureLive();
    if (!active) throw new Error('Renderer device is unavailable');
    if (command.viewProjection.length !== 16 || command.planes.length !== 24 || !Number.isFinite(command.seconds)) {
      throw new RangeError('Invalid render frame');
    }
    if (kind === 'webgl2' && (motionAmplitude || pose)) {
      fallback.span = base.ids.length;
      for (let row = 0; row < fallback.span; row++) {
        if (pose) {
          pose(row, command.seconds, motionAmplitude, poseMatrix);
          poseMatrix.copyToArray(fallback.matrices, row * 16);
          continue;
        }
        const phase = command.seconds * 2 + (row % 17) * .173;
        const offset = row * 16 + 12;
        fallback.matrices[offset] = base.matrices[offset] + Math.sin(phase) * motionAmplitude;
        fallback.matrices[offset + 1] = base.matrices[offset + 1] + Math.cos(phase) * motionAmplitude * .25;
      }
    }
    if (drawing) throw new Error('A renderer command is already pending');
    drawing = true;
    try {
      if (fences.length >= 2) await fences.shift();
      ensureLive();
      const renderer = active;
      const eye = command.viewOrigin ?? [0, 0, 0];
      const result = await renderer.frame({ matrix: command.viewProjection, planes: command.planes, eye },
        { seconds: command.seconds, audit: diagnostic });
      if (!result.timed) throw new Error('Renderer frame was superseded');
      if (renderer.errors?.length) throw new Error(renderer.errors.join('\n'));
      if (result.fence && !diagnostic && active === renderer) fences.push(result.fence);
      return result;
    } finally { drawing = false; }
  }
  return {
    get capabilities() {
      const gpu = kind === 'webgpu';
      return { backend: kind, residentCulling: gpu, indirectDraws: gpu, gpuAnimation: gpu && (motionAmplitude > 0 || Boolean(pose)),
        gpuLod: gpu && lodDistance > 0, timestampQueries: Boolean(active?.timestampsSupported),
        gpuTerrain: gpu && packet.terrain !== undefined };
    },
    get fallbackReason() { return fallbackReason; },
    get geometryBytes() {
      const memory = active?.memory;
      return memory && { vertices: memory['geometry-vertex-arena'], indices: memory['geometry-index-arena'] };
    },
    lost,
    async submit(command) {
      const { timed } = await frame(command, false);
      return { submittedAt: timed.submitAt, drawCalls: timed.drawCalls, dispatches: timed.dispatches,
        uploadBytes: timed.uploadBytes, readbackBytes: timed.readbackBytes };
    },
    async audit(command) {
      if (!audit) throw new Error('Audit was disabled at creation');
      const { timed, fence } = await frame(command, true);
      await fence;
      return timed;
    },
    updateTerrain(chunks) {
      ensureLive();
      if (drawing) throw new Error('Wait for command submission before editing terrain');
      if (!active || packet.terrain === undefined) throw new Error('This renderer has no terrain table');
      const updates = terrainEdits(chunks, terrain);
      if (updates.length) active.stageTerrain(updates);
      for (const chunk of updates) terrain.set(chunk.id, chunk);
      return updates.length;
    },
    simulateLoss() { active?.device?.destroy(); },
    dispose() {
      if (disposed) return;
      disposed = true;
      active?.close();
      active = undefined;
      terrain.clear();
      fences.length = 0;
      lostResolve({ reason: 'disposed' });
    },
  };
}
