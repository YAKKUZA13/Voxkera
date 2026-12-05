self.onmessage = ({ data: { id, bytes, seed } }) => {
  const buffer = new Uint8Array(bytes);
  buffer.fill((id + seed) % 251);
  self.postMessage({ id, buffer }, [buffer.buffer]);
};
