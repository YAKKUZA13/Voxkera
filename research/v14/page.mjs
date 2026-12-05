import { makeWorld } from '../../examples/terrain/src/world.ts';
import { allocate, digest, fill, verifyRaster } from './scalar.mjs';
import { createWebGl } from './webgl.mjs';
import { createWebGpu } from './webgpu.mjs';

const gpuCanvas = document.querySelector('#compute'), glCanvas = document.querySelector('#fallback');
const frame = () => new Promise(requestAnimationFrame);
const now = () => performance.now();

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function createPath(mode, side) {
  const start = now();
  const scalar = mode === 'cpu' ? allocate(side) : null;
  const gpu = mode === 'cpu' ? null : await createWebGpu(gpuCanvas, side, mode === 'resident');
  if (mode !== 'cpu' && !gpu) return null;
  const gl = mode === 'resident' ? null : createWebGl(glCanvas, side);
  const setupMs = now() - start;
  const footprint = {
    glVertexBytes: gl?.bufferBytes ?? 0,
    gpuBuffersBytes: gpu?.bufferBytes ?? 0,
    cpuPersistentBytes: scalar ? Object.values(scalar).reduce((sum, view) => sum + view.byteLength, 0) : 0,
    cpuReadbackBytesPerDraw: mode === 'readback' ? side * side * 96 : 0,
    cpuToGpuBytesPerDraw: (mode === 'cpu' ? 0 : 16) + (gl?.bufferBytes ?? 0),
    renderSurfacePixels: gpuCanvas.width * gpuCanvas.height,
  };
  return {
    gpu, gl, setupMs, footprint,
    setup: gpu?.setup ?? null,
    environment: { adapter: gpu?.detail ?? null, renderer: gl?.renderer ?? null },
    async draw(seed, phase) {
      const start = now();
      const timeline = {};
      let vertices;
      if (scalar) {
        phase('cpu-prepare');
        Object.assign(timeline, fill(side, seed, scalar));
        vertices = scalar.vertices;
      } else {
        phase('gpu-submit');
        Object.assign(timeline, gpu.encode(seed));
        if (gl) {
          phase('map-vertices');
          const { data, ...read } = await gpu.readVertices();
          vertices = data;
          Object.assign(timeline, read);
        }
      }
      if (gl) {
        phase('gl-submit');
        const { sync, ...submitted } = gl.draw(vertices);
        Object.assign(timeline, submitted);
        phase('gl-fence');
        Object.assign(timeline, await gl.finish(sync));
      } else {
        phase('gpu-fence');
        Object.assign(timeline, await gpu.finish());
      }
      return { ...timeline, wallMs: now() - start };
    },
    async verify(seed) {
      const expected = allocate(side);
      fill(side, seed, expected);
      const output = gpu ? await gpu.audit(seed) : expected;
      const hashes = {};
      for (const key of ['heights', 'masks', 'vertices']) {
        hashes[key] = await digest(output[key]);
        assert(!gpu || hashes[key] === await digest(expected[key]), `${mode} ${side}: ${key} parity`);
      }
      let pixels = output.pixels;
      if (gl) {
        const { sync } = gl.draw(output.vertices);
        await gl.finish(sync);
        pixels = gl.pixels();
      }
      verifyRaster(side, expected, pixels, gpuCanvas.width, gpuCanvas.height);
      hashes.raster = await digest(pixels);
      return hashes;
    },
    close() {
      gl?.dispose();
      gpu?.dispose();
    },
  };
}

function inspectScalarWorld(seed) {
  const side = 16, world = makeWorld(side, 'sparse', seed, 1, { columns: 1 });
  const data = allocate(side);
  fill(side, seed, data);
  let voxels = 0;
  for (let z = 0; z < side; z++) for (let x = 0; x < side; x++) {
    const height = data.heights[x + side * z];
    for (let y = 0; y < side; y++) {
      const material = y === height - 1 ? 2 : y < height ? 1 : 0;
      assert(world.read(x, y, z) === material, 'heightfield and terrain world occupancy differ');
      voxels += Number(material > 0);
    }
  }
  return { heightColumns: side * side, voxels, palette: [1, 2] };
}

let inputPhase = 'idle', active = false;
let pendingInputs = [];
window.addEventListener('keydown', event => {
  if (active && event.code === 'KeyD' && event.isTrusted) {
    pendingInputs.push({ phase: inputPhase, eventAt: event.timeStamp, handlerAt: now() });
  }
});
const setPhase = phase => { inputPhase = phase; };
window.runTerrainCompute = async ({ mode, side, seed, repeats }) => {
  const path = await createPath(mode, side);
  if (!path) return { available: false, mode, side };
  try {
    const firstAt = now();
    const first = await path.draw(seed, setPhase);
    first.sincePathSetupMs = now() - firstAt + path.setupMs;
    const proof = await path.verify(seed);
    const nextProof = await path.verify(seed + 11);
    assert(proof.heights !== nextProof.heights, 'fixture does not vary by seed');
    for (let i = 0; i < 3; i++) await path.draw(seed + i, setPhase);
    const samples = [], inputs = [];
    active = true;
    let previousFrame = await frame();
    for (let i = 0; i < repeats; i++) {
      setPhase('await-frame');
      const timestamp = await frame();
      const stat = await path.draw(seed + i, setPhase);
      const completedAt = now();
      for (const input of pendingInputs) inputs.push({
        phase: input.phase, handlerWaitMs: Math.max(0, input.handlerAt - input.eventAt),
        inputToDrawMs: completedAt - input.eventAt, frame: i + 1,
      });
      pendingInputs = [];
      samples.push({ frame: i + 1, frameIntervalMs: timestamp - previousFrame, ...stat });
      previousFrame = timestamp;
    }
    assert(!path.gpu?.errors.length, path.gpu?.errors.join('\n') ?? '');
    return { available: true, mode, side, seed, fixture: inspectScalarWorld(seed),
      setupMs: path.setupMs, first, samples, inputs, proof, nextProof, footprint: path.footprint, setup: path.setup, environment: path.environment };
  } finally {
    active = false;
    pendingInputs = [];
    setPhase('idle');
    path.close();
  }
};

window.terrainComputeSampling = () => active;

window.testTerrainFallback = async (resident, expectedReason) => {
  const seed = 431, side = 16;
  const candidate = await createPath(resident ? 'resident' : 'readback', side);
  let result;
  let lostInfo = null;
  let inFlight;
  let selected = candidate;
  if (candidate) {
    let generation = 0;
    const deviceLost = candidate.gpu.lost.then(info => {
      generation++;
      selected = null;
      return info;
    });
    const token = generation;
    candidate.gpu.encode(seed);
    const work = (resident ? candidate.gpu.finish() : candidate.gpu.readVertices())
      .then(() => ({ resolved: true }), error => ({ resolved: false, rejection: error.name }));
    candidate.gpu.device.destroy();
    lostInfo = await deviceLost;
    inFlight = { ...await work, staleResultRejected: token !== generation };
    assert(inFlight.staleResultRejected, 'lost device generation accepted a stale result');
    candidate.close();
  }
  const reason = lostInfo?.reason ?? 'webgpu-unavailable';
  assert(reason === expectedReason, `Unexpected fallback reason: ${reason}`);
  assert(!selected, 'WebGL fallback was not selected');
  const fallback = await createPath('cpu', side);
  try {
    const draw = await fallback.draw(seed, () => {});
    result = { reason, lostInfo, inFlight: inFlight ?? null, selected: 'webgl2',
      proof: await fallback.verify(seed), wallMs: draw.wallMs, renderer: fallback.environment.renderer };
  } finally { fallback.close(); }
  return result;
};
