const mode = new URL(location.href).pathname.split('/')[1];
if (!crossOriginIsolated) throw new Error('Expected COOP/COEP');

if (mode === 'native') {
  const source = new URL('./native-worker.mjs', import.meta.url);
  let ports;
  function expect(worker, method, args) {
    return new Promise((resolve, reject) => {
      worker.onmessage = ({ data }) => data.error ? reject(new Error(data.error)) : resolve(data.value);
      worker.onerror = event => reject(new Error(event.message));
      worker.onmessageerror = () => reject(new Error('Invalid H15 native worker reply'));
      worker.postMessage({ method, args });
    });
  }
  const both = (method, ...args) => Promise.all(ports.map(worker => expect(worker, method, args)));
  const sum = (parts, field) => parts.reduce((total, row) => total + row[field], 0);
  globalThis.h15 = {
    async open() {
      const start = performance.now();
      ports = [0, 1].map(() => new Worker(source, { type: 'module' }));
      await Promise.all(ports.map((worker, lane) => expect(worker, 'open', [lane])));
      return performance.now() - start;
    },
    async pulse(round, count) {
      const start = performance.now();
      const parts = await both('pulse', round, count);
      return {
        entries: sum(parts, 'entries'), payloadBytes: sum(parts, 'payloadBytes'),
        kernelMs: Math.max(...parts.map(row => row.kernelMs)), roundTripMs: performance.now() - start,
      };
    },
    async snapshot(round) {
      if (!ports) return { stats: null, checkedRoots: 0 };
      const checked = await both('snapshot', round);
      return { stats: null, checkedRoots: checked[0] + checked[1] };
    },
    async cleanup() {
      await both('cleanup');
      return { checkedRoots: 0 };
    },
    stop() {
      ports.forEach(worker => worker.terminate());
      ports = null;
    },
  };
} else {
  await import('./page.js');
  const { open, pulse, snapshot, cleanup, stop } = globalThis.h07;
  globalThis.h15 = { open: () => open(false), pulse, snapshot, cleanup, stop };
}
