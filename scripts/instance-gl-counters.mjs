export function installGpuCounters({ canvasId = 'canvas' } = {}) {
  const states = new WeakMap();
  let live;
  const counters = () => ({ drawCalls: 0, instancedCalls: 0, submittedInstances: 0, submittedIndices: 0, uploadBytes: 0, bufferSubDataCalls: 0 });
  function state(gl) {
    if (canvasId !== null && gl.canvas.id !== canvasId) return undefined;
    if (!states.has(gl)) {
      live = { buffers: new WeakMap(), bindings: new Map(), elements: new WeakMap(), vao: null,
        counters: counters(), bytes: 0, peakBytes: 0 };
      states.set(gl, live);
    }
    return states.get(gl);
  }
  function bound(gl, target) {
    return target === 34963 && gl.vao ? gl.elements.get(gl.vao) : gl.bindings.get(target);
  }
  function wrap(prototype, name, observe) {
    const raw = prototype[name];
    if (typeof raw !== 'function') return;
    prototype[name] = function (...args) {
      const result = raw.apply(this, args);
      const current = state(this);
      if (current) observe(current, args);
      return result;
    };
  }
  const bytes = (data, offset = 0, length = 0) => {
    const stride = data.BYTES_PER_ELEMENT ?? 1;
    return length ? length * stride : data.byteLength - offset * stride;
  };
  for (const prototype of [WebGLRenderingContext.prototype, WebGL2RenderingContext.prototype]) {
    wrap(prototype, 'bindVertexArray', (s, [vao]) => { s.vao = vao; });
    wrap(prototype, 'bindBuffer', (s, [target, buffer]) => {
      if (target === 34963 && s.vao) s.elements.set(s.vao, buffer);
      else s.bindings.set(target, buffer);
    });
    wrap(prototype, 'bufferData', (s, [target, data, , offset, length]) => {
      const buffer = bound(s, target);
      if (!buffer) return;
      const size = typeof data === 'number' ? data : data ? bytes(data, offset, length) : 0;
      s.bytes += size - (s.buffers.get(buffer) ?? 0);
      s.peakBytes = Math.max(s.bytes, s.peakBytes);
      s.buffers.set(buffer, size);
      if (typeof data !== 'number') s.counters.uploadBytes += size;
    });
    wrap(prototype, 'bufferSubData', (s, [, , data, offset, length]) => {
      s.counters.uploadBytes += bytes(data, offset, length);
      s.counters.bufferSubDataCalls++;
    });
    wrap(prototype, 'deleteBuffer', (s, [buffer]) => {
      s.bytes -= s.buffers.get(buffer) ?? 0;
      s.buffers.delete(buffer);
    });
    for (const [command, index, instanceIndex] of [['drawElements', 1], ['drawArrays', 2],
      ['drawElementsInstanced', 1, 4], ['drawArraysInstanced', 2, 3]]) {
      wrap(prototype, command, (s, args) => {
        const instances = instanceIndex === undefined ? 1 : args[instanceIndex];
        s.counters.drawCalls++;
        if (instanceIndex !== undefined) s.counters.instancedCalls++;
        s.counters.submittedInstances += instances;
        s.counters.submittedIndices += args[index] * instances;
      });
    }
  }
  window.__instanceGl = {
    reset() { if (live) { live.counters = counters(); live.peakBytes = live.bytes; } },
    read() { return { ...(live?.counters ?? counters()), residentBytes: live?.bytes ?? 0, peakResidentBytes: live?.peakBytes ?? 0 }; },
  };
}
