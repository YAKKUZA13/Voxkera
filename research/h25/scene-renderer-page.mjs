import { createSceneRenderer } from './scene-renderer.mjs';
import { makeGeometryProvider } from './geometry.mjs';
import { cameraFrame } from './visibility.mjs';
import { proxyGeometry } from './fixture.mjs';
import { makeWorld } from '../../examples/terrain/src/world.ts';
import { Matrix, Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { createCpuArticulation } from './articulation.mjs';
import owl from '../../examples/asset-game/public/assets/studio-owl.json?raw';

const query = new URLSearchParams(location.search);
const canvas = document.querySelector('canvas'), output = document.querySelector('output');
const audit = query.has('audit');
const withRig = query.has('rig');
const count = audit ? 64 : 1000;
const ids = Uint32Array.from({ length: count }, (_, i) => i + 1);
const matrices = new Float32Array(count * 16), bounds = new Float32Array(count * 4);
const parents = new Int32Array(count).fill(-1), joints = new Float32Array(count * 4);
for (let i = 0; i < count; i++) {
  const x = (i % 16 - 7.5) * 2.4, y = Math.floor(i / 16) % 4 - 1.5;
  const z = 8 + Math.floor(i / 32) * 8 + (i % 2) * 4;
  const child = withRig && i % 2 !== 0;
  if (child) {
    parents[i] = i - 1;
    joints.set([.5, .8, -.3, i * .12], i * 4);
  }
  matrices.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, ...(child ? [0, -.2, 1.4] : [x, y, z]), 1], i * 16);
  bounds.set(withRig ? [0, 0, 0, .8] : [x, y, z, .8], i * 4);
}
const articulation = withRig ? { parents, joints } : undefined;
const cpuPose = articulation && createCpuArticulation(matrices, articulation);
const referenceMatrix = new Matrix(), referenceCenter = Vector3.Zero();
const terrainInput = query.has('terrain') ? makeWorld(16, 'sparse', 417, 1).prepare(0) : undefined;
const terrain = terrainInput && [{ id: 8, revision: 1, ...terrainInput, origin: [-8, -4, 8] }];
const closeGeometry = makeGeometryProvider(owl)(0), distantGeometry = proxyGeometry(0);
if (query.has('half-fixture')) {
  for (const mesh of [closeGeometry, distantGeometry]) mesh.positions = mesh.positions.map(Math.f16round);
}
const scene = await createSceneRenderer(canvas, {
  geometry: id => id === 0 ? closeGeometry : distantGeometry,
  material: () => ({ rgba: [.76, .58, .34, 1] }),
  instances: { ids, matrices, bounds, groups: [{ id: 0, count, start: 0, materialId: 0, geometryId: 0,
    distantGeometryId: 1 }], groupByRow: new Uint32Array(count), live: new Uint8Array(count).fill(1), articulation },
  terrain,
}, { motionAmplitude: .5, lodDistance: 19, audit, compactGeometry: !query.has('full-geometry') });
const aspect = canvas.width / canvas.height;
function command(seconds) {
  const viewOrigin = [0, 0, 0];
  const { matrix, planes } = cameraFrame({ eye: viewOrigin, aspect });
  return { viewOrigin, viewProjection: matrix, planes, seconds };
}
if (audit) {
  window.nativeScene = {
    capabilities: () => scene.capabilities,
    geometryBytes: () => scene.geometryBytes,
    audit: async seconds => {
      const { timed, expected } = { timed: await scene.audit(command(seconds)), expected: [[], []] };
      const { planes } = command(seconds);
      let matrixError = 0;
      for (let row = 0; row < count; row++) {
        const phase = seconds * 2 + (row % 17) * .173;
        let x = bounds[row * 4] + Math.sin(phase) * .5;
        let y = bounds[row * 4 + 1] + Math.cos(phase) * .125;
        let z = bounds[row * 4 + 2];
        const radius = bounds[row * 4 + 3];
        if (cpuPose) {
          cpuPose(row, seconds, .5, referenceMatrix);
          referenceMatrix.getTranslationToRef(referenceCenter);
          ({ x, y, z } = referenceCenter);
          for (let i = 0; i < 16; i++) {
            matrixError = Math.max(matrixError, Math.abs(referenceMatrix.m[i] - timed.auditTransforms[row * 16 + i]));
          }
        }
        let visible = true;
        for (let p = 0; p < 24; p += 4) {
          if (planes[p] * x + planes[p + 1] * y + planes[p + 2] * z + planes[p + 3] < -radius - .001) visible = false;
        }
        if (visible) expected[Number(Math.hypot(x, y, z) >= 19)].push(row);
      }
      const visibility = timed.auditVisibility;
      return { expected, actual: visibility && Array.from(visibility.counts, (size, group) =>
        Array.from(visibility.indices.slice(group * count, group * count + size)).sort((a, b) => a - b)),
        overflow: visibility?.overflow, pixelHash: timed.pixelHash, drawCalls: timed.drawCalls,
        matrixError, terrainDraws: timed.terrainDraws, dispatches: timed.dispatches };
    },
    frame: seconds => scene.submit(command(seconds)),
    reason: () => scene.fallbackReason,
    editTerrain: revision => scene.updateTerrain([{ ...terrain[0], revision, halo: new Uint8Array(terrain[0].halo.length) }]),
    simulateLoss: () => scene.simulateLoss(),
    dispose: () => scene.dispose(),
  };
} else {
  let request;
  async function frame(now) {
    try {
      const result = await scene.submit(command(now / 1000));
      output.value = `${scene.capabilities.backend} · ${count} instances · ${result.drawCalls} draw commands`;
      request = requestAnimationFrame(frame);
    } catch (error) {
      output.value = String(error);
    }
  }
  request = requestAnimationFrame(frame);
  window.addEventListener('pagehide', () => { cancelAnimationFrame(request); scene.dispose(); }, { once: true });
}
