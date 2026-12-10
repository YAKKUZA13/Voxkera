import { Engine } from '@babylonjs/core/Engines/engine.js';
import { Scene } from '@babylonjs/core/scene.js';
import { ArcRotateCamera } from '@babylonjs/core/Cameras/arcRotateCamera.js';
import { HemisphericLight } from '@babylonjs/core/Lights/hemisphericLight.js';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { compileCharacterAsset } from '@voxkera/voxel-core';
import { createCharacterAssetTemplate, collectRigMeshes } from '@voxkera/voxel-babylon';
import recipe from '../../examples/asset-game/public/assets/studio-owl.json';

const canvas = document.querySelector('canvas');
const engine = new Engine(canvas, true, { preserveDrawingBuffer: true });
const gl = canvas.getContext('webgl2');
const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
const compiled = compileCharacterAsset(recipe);
if (!compiled.ok) throw new Error(JSON.stringify(compiled.errors));

window.runDense = async (count, variant, samples = 45) => {
  const scene = new Scene(engine);
  const width = Math.ceil(Math.sqrt(count));
  const camera = new ArcRotateCamera('camera', -Math.PI / 2, .92,
    count === 25 ? 13 : width * 2.2, Vector3.Zero(), scene);
  new HemisphericLight('light', Vector3.Up(), scene);
  const template = createCharacterAssetTemplate(scene, compiled.asset, { origin: 'ground' });
  const start = performance.now();
  const actors = Array.from({ length: count }, (_, i) => {
    const actor = variant === 'instance' ? template.instantiateShared() : template.instantiate();
    actor.root.position.set((i % width - width / 2) * 1.15, 0, (Math.floor(i / width) - width / 2) * 1.25);
    return { actor, meshes: actor.meshes ?? collectRigMeshes(actor.root) };
  });
  const layoutMs = performance.now() - start;
  for (let i = 0; i < 10 || !scene.isReady(); i++) {
    if (i > 1200) throw new Error('Dense scene never became ready');
    await frame();
    scene.render();
  }
  const stamps = [];
  const draws = [];
  for (let i = 0; i < samples; i++) {
    const at = await frame();
    for (const [index, { actor }] of actors.entries()) actor.root.rotation.y = (i + index % 17) / 19;
    camera.alpha = -Math.PI / 2 + i * .0005;
    const previousDraws = engine._drawCalls?.current;
    scene.render();
    stamps.push(at);
    draws.push(previousDraws === undefined ? null : engine._drawCalls.current - previousDraws);
  }
  const bytes = new Uint8Array(canvas.width * canvas.height * 4);
  gl.readPixels(0, 0, canvas.width, canvas.height, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
  const pixels = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
    byte => byte.toString(16).padStart(2, '0')).join('');
  const visible = scene.getActiveMeshes().length;
  const native = actors.filter(({ actor }) => actor.instanced).length;
  template.dispose();
  if (template.liveInstances !== count) throw new Error('Early template disposal');
  for (const { actor } of actors) actor.dispose();
  if (template.liveInstances !== 0 || scene.meshes.length) throw new Error('Leaked scene meshes');
  scene.dispose();
  return { count, variant, layoutMs, pixels, visible, native, draws,
    frameMs: stamps.slice(1).map((at, i) => at - stamps[i]) };
};
