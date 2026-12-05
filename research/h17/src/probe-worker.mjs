self.onmessage = ({ data: shared }) => {
  const count = shared ? Atomics.add(new Int32Array(shared), 0, 7) + 7 : null;
  self.postMessage({
    isolated: self.crossOriginIsolated,
    secure: self.isSecureContext,
    sab: typeof SharedArrayBuffer === 'function',
    atomics: typeof Atomics === 'object',
    count,
  });
};
