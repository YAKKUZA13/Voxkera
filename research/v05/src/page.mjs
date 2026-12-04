import { ArcRotateCamera } from '@babylonjs/core/Cameras/arcRotateCamera.js';
import { Engine } from '@babylonjs/core/Engines/engine.js';
import { HemisphericLight } from '@babylonjs/core/Lights/hemisphericLight.js';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial.js';
import { Color4 } from '@babylonjs/core/Maths/math.color.js';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { Mesh } from '@babylonjs/core/Meshes/mesh.js';
import { Scene } from '@babylonjs/core/scene.js';
import { auditSurface, fingerprintMeshes } from '../../../examples/terrain/src/audit.ts';
import { readMeshBuffers } from '../../../examples/terrain/src/mesh-buffers.ts';
import { uploadTerrainMesh } from '../../../examples/terrain/src/mesh-upload.ts';
import { maxQuads } from '../../../examples/terrain/src/meshing-protocol.ts';
import { makeWorld } from '../../../examples/terrain/src/world.ts';
import { openBackend } from './backends.mjs';

const engine = new Engine(document.querySelector('#terrain'), true);
const scene = new Scene(engine);
scene.clearColor = new Color4(.09, .14, .2, 1);
const camera = new ArcRotateCamera('camera', -Math.PI / 2, .95, 32, Vector3.Zero(), scene);
camera.minZ = .1;
const light = new HemisphericLight('sky', new Vector3(.3, 1, -.4), scene);
light.groundColor.set(.29, .31, .35);
const material = new StandardMaterial('terrain', scene);
material.specularColor.setAll(0);
const meshes = new Map();
let backend, world, mode, frameWaiter;

engine.runRenderLoop(() => {
  const start = performance.now();
  scene.render();
  if (!frameWaiter || !scene.isReady()) return;
  const visible = scene.getActiveMeshes().length;
  if (!visible) return;
  const end = performance.now();
  const { resolve, timeout } = frameWaiter;
  frameWaiter = undefined;
  clearTimeout(timeout);
  resolve({ start, end, visible });
});

function frame() {
  if (frameWaiter) throw new Error('Already waiting for a rendered V05 frame');
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      frameWaiter = undefined;
      reject(new Error('No visible Babylon terrain frame'));
    }, 12000);
    frameWaiter = { resolve, timeout };
  });
}

function clear() {
  for (const mesh of meshes.values()) mesh.dispose();
  meshes.clear();
}

window.v05 = {
  async open(profile, requested, seed) {
    mode = requested;
    const { side, count } = profile;
    world = makeWorld(side, 'mixed', seed, count);
    if (mode === 'rayon' && !crossOriginIsolated) throw new Error('Rayon needs a cross-origin isolated page');
    camera.setTarget(new Vector3(side * (count === 1 ? .5 : .98), side * .45, side * .58));
    camera.radius = side * 1.28;
    backend = await openBackend(mode);
    return { ...backend.startup, crossOriginIsolated };
  },
  async step(index, audit) {
    const start = performance.now();
    const { side, ids } = world;
    if (index) {
      const x = ids.length === 1 ? (side >> 1) - 1 : side - 1;
      const y = (side >> 1) - 1 + index % 3, z = (side >> 1) + index % 5 - 2;
      world.brush([[x, y, z], [x + 1, y, z], [x, y, z + 1]]);
    }
    const inputs = ids.map(id => world.prepare(id));
    const haloBytes = inputs.reduce((total, input) => total + input.halo.byteLength, 0);
    const prepared = performance.now();
    const output = await backend.build(inputs);
    const received = performance.now();
    const packets = new Map(output.map(({ buffer }, index) => [ids[index], readMeshBuffers(buffer, maxQuads(side, 'exact'))]));
    const checked = performance.now();
    clear();
    for (const [id, packet] of packets) {
      if (!packet.indices.length) continue;
      const mesh = new Mesh(`terrain:${id}`, scene);
      mesh.material = material;
      uploadTerrainMesh(mesh, packet);
      meshes.set(id, mesh);
    }
    const submitted = performance.now();
    const rendered = await frame();
    const hashes = await fingerprintMeshes(packets);
    const surface = audit ? auditSurface(world, packets) : undefined;
    const counts = [...packets.values()].reduce((total, packet) => ({
      quads: total.quads + packet.materialIds.length,
      bytes: total.bytes + packet.buffer.byteLength,
    }), { quads: 0, bytes: 0 });
    const transfer = mode !== 'ts-main' && mode !== 'wasm-main';
    const work = output.map(result => result.timing);
    return {
      index, hashes, surface, ...counts, chunks: packets.size, visible: rendered.visible, residentWasmBytes: backend.memory(),
      work, inputTransferBytes: transfer ? haloBytes : 0, outputTransferBytes: transfer ? counts.bytes : 0,
      times: { prepareMs: prepared - start, dispatchAndBuildMs: received - prepared, decodeMs: checked - received,
        gpuSubmitMs: submitted - checked, frameWaitMs: rendered.end - submitted, endToEndMs: rendered.end - start },
    };
  },
  growth() { return backend.growth(); },
  close() {
    engine.stopRenderLoop();
    backend.close();
    clear();
    scene.dispose();
    engine.dispose();
  },
};
