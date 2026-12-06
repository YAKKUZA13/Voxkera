import assert from 'node:assert/strict';
import path from 'node:path';

function replace(code, before, after) {
  const offset = code.indexOf(before);
  assert.ok(offset >= 0 && code.indexOf(before, offset + before.length) < 0, 'H24 benchmark transform anchor changed');
  return code.slice(0, offset) + after + code.slice(offset + before.length);
}

const aperture = `
const h24 = query.get('terrain-benchmark') === '1' && query.get('h24') === '1';
const h24Hybrid = h24 && query.get('h24-hybrid') === '1' && updateMode === 'mask';
let h24Ray: VoxelRay | undefined;

async function h24Pick(startedAt: number) {
  const ray = h24Ray;
  h24Ray = undefined;
  if (!ray) return null;
  const [x, from, z] = ray.origin;
  let y = world.side - 1;
  while (y >= 0 && !world.read(x, y, z)) y--;
  const expected = y >= 0 ? { x, y, z, t: from - y - .5, material: world.read(x, y, z) } : null;
  const actual = await queryTerrain(ray);
  if (expected ? !actual || actual.x !== x || actual.y !== y || actual.z !== z ||
    actual.material !== expected.material || Math.abs(actual.t - expected.t) > 1e-9 : actual !== null) {
    throw new Error('H24 picking diverged from the authoritative world');
  }
  return { actual, expected, latencyMs: performance.now() - startedAt };
}
`;

export function terrainPlugin(root, waveA, threshold) {
  const main = path.join(root, 'examples/terrain/src/main.ts').replaceAll('\\', '/');
  return {
    name: 'voxkera-h24-research-only',
    enforce: 'pre',
    resolveId(id) {
      if (id === 'h24-oracle') return path.join(root, 'research/h24/oracle.mjs');
      if (id === 'h23-voxel-faces') return path.join(waveA, 'research/h23/voxel-faces.mjs');
    },
    transform(original, id) {
      if (id.replaceAll('\\', '/') !== main) return null;
      let code = original.replaceAll('\r\n', '\n');
      code = replace(code, "  ? requestedUpdate : 'chunk';", "  ? requestedUpdate : 'chunk';\n" + aperture);
      code = replace(code, '        return previous && current.dirtyPlanes(id, previous.epoch);',
        `        const planes = previous && current.dirtyPlanes(id, previous.epoch);
        const ratio = planes?.reduce((n, axis) => n + axis.length, 0) ?? 0;
        return h24Hybrid && ratio >= ${threshold} * 3 * (current.regionSide + 1) ? undefined : planes;`);
      code = replace(code, '  const patches = commands.map(enqueueEdit);\n  const settled',
        '  const patches = commands.map(enqueueEdit);\n  const picked = h24 && h24Ray ? h24Pick(startedAt) : null;\n  const settled');
      code = replace(code, '    scheduler: terrainUpdates().status(), meshHashes };',
        '    scheduler: terrainUpdates().status(), meshHashes, ...(picked && { h24Picking: await picked }) };');
      code = replace(code, '    reset, rebuild, move, brush, edit, inspect, clear, timeOrigin:',
        `    ...(h24 && { h24: {
      ray(ray?: VoxelRay) { h24Ray = ray; },
      async audit() {
        const { h24Audit } = await import('h24-oracle');
        return h24Audit(world, published, isMeshBuffers);
      },
      state() {
        return { generation, epoch: world.epoch, volumes: world.ids.length, regionSide: world.regionSide,
          pending: terrainUpdates().status(), resident: resources(), versions: [...published].map(([id, value]) => [id, value.epoch]) };
      },
    } }),
    reset, rebuild, move, brush, edit, inspect, clear, timeOrigin:`);
      return code;
    },
  };
}

export function installTerrainBuffers() {
  const mine = new WeakMap();
  let active;
  function state(gl) {
    if (gl.canvas.id !== 'terrain') return null;
    if (!mine.has(gl)) {
      active = { bytes: 0, peak: 0, created: 0, deleted: 0, written: 0, bindings: new Map(),
        buffers: new Map(), elements: new WeakMap(), vao: null };
      mine.set(gl, active);
    }
    return mine.get(gl);
  }
  const bytes = (data, offset = 0, length = 0) => {
    const stride = data.BYTES_PER_ELEMENT ?? 1;
    return length ? length * stride : data.byteLength - offset * stride;
  };
  function wrap(prototype, name, observe) {
    const method = prototype[name];
    if (typeof method !== 'function') return;
    prototype[name] = function (...args) {
      const result = method.apply(this, args);
      const measured = state(this);
      if (measured) observe(measured, args, result);
      return result;
    };
  }
  for (const prototype of [window.WebGLRenderingContext?.prototype, window.WebGL2RenderingContext?.prototype].filter(Boolean)) {
    wrap(prototype, 'createBuffer', (s, args, buffer) => { if (buffer) s.created++; });
    wrap(prototype, 'bindVertexArray', (s, [vao]) => { s.vao = vao; });
    wrap(prototype, 'bindBuffer', (s, [target, buffer]) => {
      if (target === 34963 && s.vao) s.elements.set(s.vao, buffer);
      else s.bindings.set(target, buffer);
    });
    wrap(prototype, 'bufferData', (s, [target, data, usage, offset, length]) => {
      const buffer = target === 34963 && s.vao ? s.elements.get(s.vao) : s.bindings.get(target);
      if (!buffer) return;
      const size = typeof data === 'number' ? data : data ? bytes(data, offset, length) : 0;
      s.bytes += size - (s.buffers.get(buffer) ?? 0);
      s.buffers.set(buffer, size);
      s.peak = Math.max(s.peak, s.bytes);
      if (data && typeof data !== 'number') s.written += size;
    });
    wrap(prototype, 'bufferSubData', (s, [target, destination, data, offset, length]) => { s.written += bytes(data, offset, length); });
    wrap(prototype, 'deleteBuffer', (s, [buffer]) => {
      if (!buffer) return;
      s.deleted++;
      s.bytes -= s.buffers.get(buffer) ?? 0;
      s.buffers.delete(buffer);
    });
  }
  window.__h24Buffers = {
    begin() {
      if (active) Object.assign(active, { peak: active.bytes, created: 0, deleted: 0, written: 0 });
    },
    read() {
      if (!active) return null;
      const { bytes, peak, written, created, deleted } = active;
      return { bytes, peak, written, created, deleted };
    },
  };
}
