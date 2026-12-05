// Executed before the unchanged bundle loads. Report first draw submitted to the visible
// framebuffer for a buffer created by this operation, and bytes handed to WebGL.
export function installRenderProbe() {
  let probe;
  const states = new WeakMap();
  function state(gl) {
    let current = states.get(gl);
    if (!current) {
      current = { bindings: new Map(), vertexArrays: new WeakMap(), vao: null, target: null };
      states.set(gl, current);
    }
    return current;
  }
  function elements(current) {
    return current.vao ? current.vertexArrays.get(current.vao) : current.bindings.get(34963);
  }
  function hook(prototype, name, wrap) {
    const original = prototype[name];
    if (typeof original === 'function') prototype[name] = wrap(original);
  }
  for (const prototype of [WebGLRenderingContext.prototype, WebGL2RenderingContext.prototype]) {
    hook(prototype, 'createBuffer', original => function () {
      const buffer = original.call(this);
      if (probe && buffer) {
        const record = { buffer, at: performance.now(), bytes: 0 };
        probe.buffers.set(buffer, record);
        probe.records.push(record);
      }
      return buffer;
    });
    hook(prototype, 'bindBuffer', original => function (target, buffer) {
      const current = state(this);
      if (target === 34963 && current.vao) current.vertexArrays.set(current.vao, buffer);
      else current.bindings.set(target, buffer);
      return original.call(this, target, buffer);
    });
    hook(prototype, 'bindVertexArray', original => function (vao) {
      state(this).vao = vao;
      return original.call(this, vao);
    });
    hook(prototype, 'bindFramebuffer', original => function (target, framebuffer) {
      if (target !== 36008) state(this).target = framebuffer; // Ignore READ_FRAMEBUFFER.
      return original.call(this, target, framebuffer);
    });
    hook(prototype, 'bufferData', original => function (...args) {
      const started = probe && performance.now();
      const result = original.apply(this, args);
      if (!probe) return result;
      const [target, data, , offset, length] = args;
      const current = state(this);
      const record = probe.buffers.get(target === 34963 ? elements(current) : current.bindings.get(target));
      if (record && data && typeof data !== 'number') {
        const width = data.BYTES_PER_ELEMENT ?? 1;
        const bytes = offset === undefined ? data.byteLength : (length || data.length - offset) * width;
        record.bytes += bytes;
        record.submitMs = (record.submitMs ?? 0) + performance.now() - started;
      }
      return result;
    });
    for (const name of ['drawElements', 'drawElementsInstanced']) {
      hook(prototype, name, original => function (...args) {
        const result = original.apply(this, args);
        if (probe) {
          const current = state(this);
          const record = probe.buffers.get(elements(current));
          if (record) {
            record.firstAnyDrawAt ??= performance.now();
            if (!current.target) record.firstDrawAt ??= performance.now();
          }
        }
        return result;
      });
    }
  }
  const arm = () => { probe = { records: [], buffers: new WeakMap() }; };
  function read(from, to) {
      const records = probe.records.filter(record => record.at >= from && record.at <= to &&
        (!probe.selected || probe.selected.has(record.buffer)));
      const firstDraws = records.flatMap(record => record.firstDrawAt === undefined ? [] : [record.firstDrawAt]);
      const allDraws = records.flatMap(record => record.firstAnyDrawAt === undefined ? [] : [record.firstAnyDrawAt]);
      return { bytes: records.reduce((sum, record) => sum + record.bytes, 0),
        submitMs: records.reduce((sum, record) => sum + (record.submitMs ?? 0), 0),
        firstVisibleAt: firstDraws.length ? Math.min(...firstDraws) : null,
        firstAnyDrawAt: allDraws.length ? Math.min(...allDraws) : null,
        drawnIndexBuffers: firstDraws.length };
  }
  window.__m0Render = {
    arm,
    selectGeometry(buffers) { if (probe) probe.selected = new Set(buffers); },
    async finish(from, to, maxFrames = 0) {
      let upload = read(from, to);
      for (let frame = 0; frame < maxFrames && upload.firstVisibleAt === null; frame++) {
        await new Promise(resolve => requestAnimationFrame(resolve));
        upload = read(from, to);
      }
      probe = undefined;
      return upload;
    },
  };
}
