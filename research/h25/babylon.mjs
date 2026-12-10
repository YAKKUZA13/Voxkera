import { FreeCamera } from '@babylonjs/core/Cameras/freeCamera.js';
import { Engine } from '@babylonjs/core/Engines/engine.js';
import { SceneInstrumentation } from '@babylonjs/core/Instrumentation/sceneInstrumentation.js';
import { Color4 } from '@babylonjs/core/Maths/math.color.js';
import { Matrix, Quaternion, Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { Mesh } from '@babylonjs/core/Meshes/mesh.js';
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData.js';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial.js';
import { Scene } from '@babylonjs/core/scene.js';
import '@babylonjs/core/Meshes/instancedMesh.js';
import { referencePlanes } from './visibility.mjs';
import { materialColor } from './fixture.mjs';
import { meshChunk } from '../../examples/terrain/src/mesh.ts';

const now = () => performance.now();
const updateMaterial = (material, [r, g, b]) => {
  material.diffuseColor.set(0, 0, 0);
  material.specularColor.set(0, 0, 0);
  material.emissiveColor.set(r, g, b);
  material.disableLighting = true;
  material.backFaceCulling = false;
};

function matrixForGL(viewProjection) {
  const gl = Float32Array.from(viewProjection);
  for (let i = 0; i < 16; i += 4) gl[i + 2] = gl[i + 2] * 2 - gl[i + 3];
  return Matrix.FromArray(gl);
}

function instancePlacement(instance, matrixArray, row) {
  const matrix = Matrix.FromArray(matrixArray, row * 16);
  matrix.decompose(instance.scaling, instance.rotationQuaternion, instance.position);
}

export function makeBabylon(canvas, world, geometry, materialFor = materialColor) {
  const started = now();
  const engine = new Engine(canvas, false, { preserveDrawingBuffer: true });
  const scene = new Scene(engine);
  const instrumentation = new SceneInstrumentation(scene);
  instrumentation.captureActiveMeshesEvaluationTime = true;
  const camera = new FreeCamera('culling camera', Vector3.Zero(), scene);
  scene.activeCamera = camera;
  scene.imageProcessingConfiguration.isEnabled = false;
  scene.clearColor = new Color4(.025, .033, .05, 1);
  const masters = new Map(), materials = new Map();
  const geometryById = new Map();
  const instances = new Array(world.ids.length);
  const meshRows = new WeakMap();
  const stableSet = new WeakMap();
  const terrain = new Map();
  let terrainMaterial;
  function stageTerrain(updates) {
    if (!updates.length) return;
    if (!terrainMaterial) {
      terrainMaterial = new StandardMaterial('resident terrain fallback', scene);
      terrainMaterial.disableLighting = true;
      terrainMaterial.emissiveColor.set(1, 1, 1);
      terrainMaterial.backFaceCulling = false;
    }
    const staged = new Map();
    try {
      for (const chunk of updates) {
        const { geometry } = meshChunk(chunk);
        const mesh = new Mesh(`terrain:${chunk.id}`, scene);
        staged.set(chunk.id, mesh);
        mesh.setEnabled(false);
        if (geometry.indices.length) {
          const vertices = new VertexData();
          vertices.positions = geometry.positions;
          vertices.indices = geometry.indices;
          vertices.colors = geometry.colors;
          vertices.normals = geometry.normals;
          vertices.applyToMesh(mesh);
        }
        mesh.material = terrainMaterial;
      }
    } catch (error) {
      staged.forEach(mesh => mesh.dispose());
      throw error;
    }
    for (const [id, mesh] of staged) {
      terrain.get(id)?.dispose();
      terrain.set(id, mesh);
      mesh.setEnabled(mesh.getTotalIndices() > 0);
    }
  }
  try {
    for (const group of world.groups) {
      if (!group.count) continue;
      if (!materials.has(group.materialId)) {
        const material = new StandardMaterial('group material ' + group.materialId, scene);
        updateMaterial(material, materialFor(group.materialId));
        materials.set(group.materialId, material);
      }
      const master = new Mesh('template ' + group.id, scene);
      if (!geometryById.has(group.geometryId)) geometryById.set(group.geometryId, geometry(group.geometryId));
      const data = geometryById.get(group.geometryId);
      const vertices = new VertexData();
      vertices.positions = data.positions;
      vertices.indices = data.indices;
      const normals = new Float32Array(data.positions.length);
      VertexData.ComputeNormals(data.positions, data.indices, normals);
      vertices.normals = normals;
      vertices.applyToMesh(master, false);
      master.material = materials.get(group.materialId);
      master.isVisible = false;
      master.isPickable = false;
      masters.set(group.id, master);
      for (let row = group.start; row < group.start + group.count; row++) {
        const instance = master.createInstance('instance ' + world.ids[row]);
        instance.isPickable = false;
        instance.rotationQuaternion = Quaternion.Identity();
        instancePlacement(instance, world.matrices, row);
        instance.setEnabled(Boolean(world.live[row]));
        instances[row] = instance;
        meshRows.set(instance, row);
        stableSet.set(instance, world.live[row]);
      }
    }
    const gl = canvas.getContext('webgl2');
    const rendererInfo = gl?.getExtension('WEBGL_debug_renderer_info');
    const support = { version: engine.webGLVersion,
      renderer: rendererInfo ? gl.getParameter(rendererInfo.UNMASKED_RENDERER_WEBGL) : null };
    if (engine.webGLVersion !== 2) {
      instrumentation.dispose();
      scene.dispose();
      engine.dispose();
      return { outcome: 'unsupported', support, reason: 'Stock Babylon did not acquire WebGL2' };
    }
    const setupMs = now() - started;
    async function frame(cameraFrame, options = {}) {
      const enteredAt = now();
      camera.freezeProjectionMatrix(matrixForGL(cameraFrame.matrix));
      scene.clearColor.r = options.marker ? .105 : .025;
      for (let row = 0; row < world.span; row++) {
        const instance = instances[row];
        instancePlacement(instance, world.matrices, row);
        if (stableSet.get(instance) !== world.live[row]) {
          instance.setEnabled(Boolean(world.live[row]));
          stableSet.set(instance, world.live[row]);
        }
      }
      const renderAt = now();
      scene.render();
      const submitAt = now();
      const timed = { enteredAt, submitAt, wallToSubmitMs: submitAt - enteredAt, cpuWorkMs: submitAt - enteredAt,
        cpuCullMs: instrumentation.activeMeshesEvaluationTimeCounter.current,
        renderEncodeMs: submitAt - renderAt, renderSubmitMs: null, stageReadMs: null, readbackBytes: 0,
        uploadBytes: null, submissions: null, visibleCount: null, drawCalls: instrumentation.drawCallsCounter.current,
        indirectDrawCalls: 0, dispatches: 0 };
      if (options.audit) {
        const active = scene.getActiveMeshes();
        timed.visibleRows = [];
        for (let i = 0; i < active.length; i++) {
          const row = meshRows.get(active.data[i]);
          if (row !== undefined) timed.visibleRows.push(row);
        }
        const rgba = await engine.readPixels(0, 0, engine.getRenderWidth(), engine.getRenderHeight());
        timed.pixelHash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', rgba)),
          byte => byte.toString(16).padStart(2, '0')).join('');
      }
      return { timed };
    }

    return { outcome: 'ready', mode: 'babylon', support, frame, stageTerrain, setup: { totalMs: setupMs },
      resources() { return { meshes: scene.meshes.length, materials: scene.materials.length, geometries: scene.geometries.length }; },
      close() {
        instrumentation.dispose();
        scene.dispose();
        const final = { meshes: scene.meshes.length, materials: scene.materials.length, geometries: scene.geometries.length };
        engine.dispose();
        return final;
      } };
  } catch (error) {
    instrumentation.dispose();
    scene.dispose();
    engine.dispose();
    throw error;
  }
}

// Only require actual submitted Babylon meshes for witnessed interior
// vertices. The adapter may cull the tighter AABB of a conservative sphere.
export function geometryWitness(world, camera, geometry) {
  const planes = referencePlanes(camera);
  const required = [];
  const geometries = new Map();
  for (const group of world.groups) {
    if (!geometries.has(group.geometryId)) geometries.set(group.geometryId, geometry(group.geometryId));
    const { positions } = geometries.get(group.geometryId);
    for (let row = group.start; row < group.start + group.count; row++) {
      if (!world.live[row]) continue;
      const offset = row * 16;
      const values = world.matrices;
      let found = false;
      // Witnesses need only prove inclusion. Pick a stable bounded subset of
      // vertices for high-poly groups because every accepted witness is exact.
      const stride = Math.max(1, Math.floor(positions.length / 3 / 96)) * 3;
      for (let i = 0; i + 2 < positions.length; i += stride) {
        const x = positions[i], y = positions[i + 1], z = positions[i + 2];
        const point = [0, 1, 2].map(axis => values[offset + axis] * x + values[offset + axis + 4] * y +
          values[offset + axis + 8] * z + values[offset + axis + 12]);
        if (planes.every(({ point: plane, normal }) => normal.reduce((sum, component, axis) =>
          sum + component * (point[axis] - plane[axis]), 0) > .002)) {
          found = true;
          break;
        }
      }
      if (found) required.push(row);
    }
  }
  return required;
}
