import { createSceneRenderer } from './scene-renderer.mjs';
import { makeGeometryProvider } from './geometry.mjs';
import { cameraFrame } from './visibility.mjs';
import { proxyGeometry } from './fixture.mjs';
import owl from '../../examples/asset-game/public/assets/studio-owl.json?raw';

const query = new URLSearchParams(location.search);
const canvas = document.querySelector('canvas'), output = document.querySelector('output');
const audit = query.has('audit');
const count = audit ? 64 : 1000;
const ids = Uint32Array.from({ length: count }, (_, i) => i + 1);
const matrices = new Float32Array(count * 16), bounds = new Float32Array(count * 4);
for (let i = 0; i < count; i++) {
  const x = (i % 16 - 7.5) * 2.4, y = Math.floor(i / 16) % 4 - 1.5;
  const z = 8 + Math.floor(i / 32) * 8 + (i % 2) * 4;
  matrices.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1], i * 16);
  bounds.set([x, y, z, .8], i * 4);
}
const closeGeometry = makeGeometryProvider(owl)(0), distantGeometry = proxyGeometry(0);
const scene = await createSceneRenderer(canvas, {
  geometry: id => id === 0 ? closeGeometry : distantGeometry,
  material: () => ({ rgba: [.76, .58, .34, 1] }),
  instances: { ids, matrices, bounds, groups: [{ id: 0, count, start: 0, materialId: 0, geometryId: 0,
    distantGeometryId: 1 }], groupByRow: new Uint32Array(count), live: new Uint8Array(count).fill(1) },
}, { motionAmplitude: .5, lodDistance: 19, audit });
const aspect = canvas.width / canvas.height;
function command(seconds) {
  const viewOrigin = [0, 0, 0];
  const { matrix, planes } = cameraFrame({ eye: viewOrigin, aspect });
  return { viewOrigin, viewProjection: matrix, planes, seconds };
}
if (audit) {
  window.nativeScene = {
    capabilities: () => scene.capabilities,
    audit: async seconds => {
      const { timed, expected } = { timed: await scene.audit(command(seconds)), expected: [[], []] };
      const { planes } = command(seconds);
      for (let row = 0; row < count; row++) {
        const phase = seconds * 2 + (row % 17) * .173;
        const x = bounds[row * 4] + Math.sin(phase) * .5;
        const y = bounds[row * 4 + 1] + Math.cos(phase) * .125;
        const z = bounds[row * 4 + 2], radius = bounds[row * 4 + 3];
        let visible = true;
        for (let p = 0; p < 24; p += 4) {
          if (planes[p] * x + planes[p + 1] * y + planes[p + 2] * z + planes[p + 3] < -radius - .001) visible = false;
        }
        if (visible) expected[Number(Math.hypot(x, y, z) >= 19)].push(row);
      }
      const visibility = timed.auditVisibility;
      return { expected, actual: visibility && Array.from(visibility.counts, (size, group) =>
        Array.from(visibility.indices.slice(group * count, group * count + size)).sort((a, b) => a - b)),
        overflow: visibility?.overflow, pixelHash: timed.pixelHash, drawCalls: timed.drawCalls };
    },
    frame: seconds => scene.submit(command(seconds)),
    reason: () => scene.fallbackReason,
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
