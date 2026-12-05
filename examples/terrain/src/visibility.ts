import type { Plane } from '@babylonjs/core/Maths/math.plane.js';
import type { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import type { Mesh } from '@babylonjs/core/Meshes/mesh.js';
import type { Scene } from '@babylonjs/core/scene.js';

export type TerrainVisibilityMode = 'babylon' | 'bounds' | 'hierarchy' | 'distance';

type Box = { minX: number; minY: number; minZ: number; maxX: number; maxY: number; maxZ: number };
type Entry = { mesh: Mesh; box: Box; distant: boolean };
type Range = { box: Box; start: number; end: number; children?: [Range, Range] };
const padding = .00001;
const leafSize = 8;

function boxFor(mesh: Mesh): Box {
  const { minimumWorld: min, maximumWorld: max } = mesh.getBoundingInfo().boundingBox;
  return { minX: min.x, minY: min.y, minZ: min.z, maxX: max.x, maxY: max.y, maxZ: max.z };
}

function boundRange(entries: Entry[], start: number, end: number): Range {
  const result = { ...entries[start].box };
  for (let i = start + 1; i < end; i++) {
    const box = entries[i].box;
    result.minX = Math.min(result.minX, box.minX); result.maxX = Math.max(result.maxX, box.maxX);
    result.minY = Math.min(result.minY, box.minY); result.maxY = Math.max(result.maxY, box.maxY);
    result.minZ = Math.min(result.minZ, box.minZ); result.maxZ = Math.max(result.maxZ, box.maxZ);
  }
  const range: Range = { box: result, start, end };
  if (end - start <= leafSize) return range;
  const axis = result.maxX - result.minX >= result.maxZ - result.minZ ? 'X' : 'Z';
  const lower = `min${axis}` as const, upper = `max${axis}` as const;
  const sorted = entries.slice(start, end).sort((a, b) => a.box[lower] + a.box[upper] - b.box[lower] - b.box[upper]);
  for (let i = 0; i < sorted.length; i++) entries[start + i] = sorted[i];
  const middle = Math.floor((start + end) / 2);
  range.children = [boundRange(entries, start, middle), boundRange(entries, middle, end)];
  return range;
}

/** -1 outside, 0 intersecting, 1 fully inside. Tests use the AABB support points. */
function classify(box: Box, planes: readonly Plane[]) {
  let contained = 1;
  for (const { normal: { x, y, z }, d } of planes) {
    const far = x * (x >= 0 ? box.maxX : box.minX) + y * (y >= 0 ? box.maxY : box.minY) +
      z * (z >= 0 ? box.maxZ : box.minZ) + d;
    if (far < -padding) return -1;
    const near = x * (x >= 0 ? box.minX : box.maxX) + y * (y >= 0 ? box.minY : box.maxY) +
      z * (z >= 0 ? box.minZ : box.maxZ) + d;
    if (near < padding) contained = 0;
  }
  return contained;
}

function distanceSquared(box: Box, point: Vector3) {
  const dx = Math.max(box.minX - point.x, point.x - box.maxX, 0);
  const dy = Math.max(box.minY - point.y, point.y - box.maxY, 0);
  const dz = Math.max(box.minZ - point.z, point.z - box.maxZ, 0);
  return dx * dx + dy * dy + dz * dz;
}

/** Test-only broad phase for the terrain scene's published, world-space, single-submesh meshes. */
export function createTerrainVisibility(scene: Scene, published: () => Iterable<Mesh>) {
  const native = scene.getActiveMeshCandidates;
  const initialFrustumClipping = scene.skipFrustumClipping;
  const candidates = { data: [] as Mesh[], length: 0 };
  let mode: TerrainVisibilityMode = 'babylon';
  let nearSquared = 0, farSquared = 0;
  let dirty = true, entries: Entry[] = [], root: Range | undefined, indexBuildMs = 0;
  let boxTests = 0, nodeTests = 0, distanceTests = 0, distanceRejected = 0, selectionMs = 0;

  function synchronize() {
    if (!dirty) return;
    const started = performance.now();
    entries = Array.from(published(), mesh => ({ mesh, box: boxFor(mesh), distant: false }));
    root = mode !== 'bounds' && entries.length ? boundRange(entries, 0, entries.length) : undefined;
    indexBuildMs = performance.now() - started;
    dirty = false;
  }

  function select() {
    const planes = scene.frustumPlanes, camera = scene.activeCamera;
    if (!planes || !camera) return native();
    synchronize();
    const started = performance.now();
    candidates.length = 0;
    boxTests = nodeTests = distanceTests = distanceRejected = 0;
    const bands = mode === 'distance' && farSquared > 0;
    const cameraPosition = camera.globalPosition;
    function include(entry: Entry) {
      if (bands) {
        distanceTests++;
        const distance = distanceSquared(entry.box, cameraPosition);
        entry.distant = distance > (entry.distant ? nearSquared : farSquared);
        if (entry.distant) { distanceRejected++; return; }
      }
      candidates.data[candidates.length++] = entry.mesh;
    }

    function scan(start: number, end: number, contained: boolean) {
      for (let i = start; i < end; i++) {
        const entry = entries[i];
        if (!contained) {
          boxTests++;
          if (classify(entry.box, planes) === -1) continue;
        }
        include(entry);
      }
    }

    function visit(range: Range) {
      nodeTests++;
      const state = classify(range.box, planes);
      if (state === -1) return;
      if (state === 1 || !range.children) scan(range.start, range.end, state === 1);
      else range.children.forEach(visit);
    }

    if (root) visit(root); else scan(0, entries.length, false);
    candidates.data.length = candidates.length;
    selectionMs = performance.now() - started;
    return candidates;
  }

  return {
    setMode(next: TerrainVisibilityMode, fogEnd: number, bandWidth: number) {
      mode = next;
      nearSquared = fogEnd > 0 ? (fogEnd + bandWidth) ** 2 : 0;
      farSquared = fogEnd > 0 ? (fogEnd + 2 * bandWidth) ** 2 : 0;
      scene.getActiveMeshCandidates = mode === 'babylon' ? native : select;
      scene.skipFrustumClipping = mode === 'babylon' ? initialFrustumClipping : true;
      dirty = true;
      indexBuildMs = selectionMs = 0;
      boxTests = nodeTests = distanceTests = distanceRejected = 0;
    },
    prepare() { if (mode !== 'babylon') synchronize(); },
    invalidate() {
      entries = []; root = undefined; candidates.length = candidates.data.length = 0;
      dirty = true;
    },
    sample() {
      return { indexBuildMs, selectionMs, boxTests, nodeTests, distanceTests, distanceRejected,
        candidates: mode === 'babylon' ? scene.meshes.length : candidates.length };
    },
  };
}
