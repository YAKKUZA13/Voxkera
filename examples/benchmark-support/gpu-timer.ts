type TimerExtension = { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number };
type GpuSample = { start: number; gpuMs: number };

/** WebGL2 elapsed queries. Start and end are synchronous commands, result polling never waits for the GPU. */
export function createGpuTimer(canvas: HTMLCanvasElement | null) {
  const gl = canvas?.getContext('webgl2');
  const ext = gl?.getExtension('EXT_disjoint_timer_query_webgl2') as TimerExtension | null | undefined;
  const samples: GpuSample[] = [];
  if (!gl || !ext) return { before() {}, after() {}, stop() {}, samples, supported: false, disjoint: 0, unresolved: 0, saturated: 0 };
  const pending: { start: number; query: WebGLQuery }[] = [];
  let active: WebGLQuery | null = null, disjoint = 0, unresolved = 0, saturated = 0;
  function clear() {
    for (const { query } of pending.splice(0)) gl!.deleteQuery(query);
  }
  return {
    supported: true, samples,
    get disjoint() { return disjoint; },
    get unresolved() { return unresolved; },
    get saturated() { return saturated; },
    before(record = true) {
      if (gl.getParameter(ext.GPU_DISJOINT_EXT)) { disjoint += pending.length; clear(); return; }
      while (pending.length && gl.getQueryParameter(pending[0]!.query, gl.QUERY_RESULT_AVAILABLE)) {
        const { start, query } = pending.shift()!;
        samples.push({ start, gpuMs: gl.getQueryParameter(query, gl.QUERY_RESULT) / 1e6 });
        gl.deleteQuery(query);
      }
      if (!record) return;
      if (pending.length >= 8) { saturated++; return; }
      active = gl.createQuery();
      if (active) gl.beginQuery(ext.TIME_ELAPSED_EXT, active);
    },
    after(start: number) {
      if (!active) return;
      gl.endQuery(ext.TIME_ELAPSED_EXT);
      pending.push({ start, query: active });
      active = null;
    },
    stop() { unresolved += pending.length; clear(); },
  };
}
