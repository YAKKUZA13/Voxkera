import { makeWorld } from '../../examples/terrain/src/world.ts';
import { meshChunk } from '../../examples/terrain/src/mesh.ts';
import { createGpuGreedy } from './gpu-greedy.mjs';
import { createRenderer } from './gpu-render.mjs';
import { classify, compact, worstFaceCount } from './unit-faces.mjs';

function verifyCoverage(input, quads) {
  const { side } = input;
  const expected = compact(classify(input), worstFaceCount(side)).words;
  const remaining = new Set(expected);
  for (let i = 0; i < quads.length; i += 2) {
    const word = quads[i], start = word & 262143, direction = (word >>> 18) & 7;
    const axis = direction >> 1;
    const uStride = side ** ((axis + 1) % 3), vStride = side ** ((axis + 2) % 3);
    const uSpan = quads[i + 1] & 127, vSpan = quads[i + 1] >>> 7;
    for (let u = 0; u < uSpan; u++) for (let v = 0; v < vSpan; v++) {
      const covered = (word & ~262143) | (start + u * uStride + v * vStride);
      if (!remaining.delete(covered)) throw new Error('Duplicate or mismatched GPU face');
    }
  }
  if (remaining.size) throw new Error(`Missing ${remaining.size} GPU faces`);
}

function comparison(expected, actual) {
  let different = 0, max = 0;
  for (let i = 0; i < expected.length; i += 4) {
    let delta = 0;
    for (let channel = 0; channel < 3; channel++) {
      delta = Math.max(delta, Math.abs(expected[i + channel] - actual[i + channel]));
    }
    if (delta > 1) different++;
    max = Math.max(max, delta);
  }
  return { different, max };
}

window.runGpuGreedy = async () => {
  const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) return { unsupported: true };
  const device = await adapter.requestDevice();
  const errors = [];
  device.addEventListener('uncapturederror', event => errors.push(event.error.message));
  const renderer = await createRenderer(device, { width: 640, height: 360, greedy: true });
  const greedy = await createGpuGreedy(device);
  const results = [];
  try {
    for (const [fixture, side] of [['solid', 16], ['mixed', 16], ['checkerboard', 16], ['mixed', 32]]) {
      const world = makeWorld(side, fixture, 417, 2);
      const packets = world.ids.map(id => ({ input: world.prepare(id) }));
      const jobs = packets.map(({ input }) => {
        const job = greedy.allocate(input.side);
        const binding = renderer.chunkBinding(input, job.quads, job.status, null, true);
        return { job, binding };
      });
      renderer.camera(packets);
      const trials = [];
      try {
        for (let generation = 0; generation <= 8; generation++) {
          if (generation === 8) {
            world.paint([[side - 1, side >> 1, 4], [side, side >> 1, 4]], 0);
            world.ids.forEach((id, i) => { packets[i].input = world.prepare(id); });
          }
          const verified = generation === 0 || generation === 8;
          let cpuProof, gpuProof;
          const trial = { generation, verified };
          for (const route of generation % 2 ? ['cpu', 'gpu'] : ['gpu', 'cpu']) {
            const start = performance.now();
            const encoder = device.createCommandEncoder();
            let entries, checks, uploaded = 0;
            if (route === 'cpu') {
              const meshes = packets.map(({ input }) => meshChunk(input).geometry);
              entries = meshes.map(mesh => {
                const Index = mesh.positions.length > 65536 * 3 ? Uint32Array : Uint16Array;
                const entry = renderer.geometryUpload(Float32Array.from(mesh.positions),
                  Float32Array.from(mesh.colors), Index.from(mesh.indices));
                uploaded += entry.uploadBytes;
                return entry;
              });
              cpuProof = { quads: meshes.reduce((sum, mesh) => sum + mesh.indices.length / 6, 0) };
            } else {
              entries = jobs.map(({ binding }) => binding);
              jobs.forEach(({ job }, index) => {
                uploaded += job.encode(encoder, packets[index].input, generation);
              });
              if (verified) checks = jobs.map(({ job }) => job.audit(encoder));
            }
            renderer.draw(encoder, entries);
            const readPixels = verified ? renderer.readPixels(encoder) : null;
            device.queue.submit([encoder.finish()]);
            const submitted = performance.now();
            await device.queue.onSubmittedWorkDone();
            trial[route] = {
              cpuMs: submitted - start, readyAndDrawMs: performance.now() - start, uploaded,
              reservedBytes: route === 'cpu' ? entries.reduce((sum, entry) => sum + entry.bytes, 0)
                : jobs.reduce((sum, { job, binding }) => sum + job.bytes + binding.bytes, 0),
            };
            if (route === 'cpu') entries.forEach(entry => entry.destroy());
            if (verified && route === 'cpu') cpuProof.pixels = await readPixels.read();
            if (verified && route === 'gpu') {
              const results = await Promise.all(checks.map(read => read()));
              let quads = 0;
              results.forEach((item, index) => {
                if (item.status[4] || item.status[5] !== generation) throw new Error('GPU generation or capacity mismatch');
                verifyCoverage(packets[index].input, item.quads);
                quads += item.quads.length / 2;
              });
              gpuProof = { pixels: await readPixels.read(), quads };
            }
          }
          if (verified) trial.proof = { cpuQuads: cpuProof.quads, gpuQuads: gpuProof.quads,
            raster: comparison(cpuProof.pixels, gpuProof.pixels) };
          trials.push(trial);
        }
      } finally {
        jobs.forEach(({ job, binding }) => { binding.destroy(); job.dispose(); });
      }
      results.push({ fixture, side, trials });
    }
    const overflow = greedy.allocate(16, 0);
    try {
      const input = makeWorld(16, 'solid', 417, 1).prepare(0);
      const encoder = device.createCommandEncoder();
      overflow.encode(encoder, input, 99);
      const read = overflow.audit(encoder);
      device.queue.submit([encoder.finish()]);
      const { status } = await read();
      return { adapter: adapter.info.description, errors, results, overflow: Array.from(status) };
    } finally { overflow.dispose(); }
  } finally { renderer.dispose(); device.destroy(); }
};
