// Diagnostics for the pinned 0.2.0 ABI. The coordinator verifies this layout
// through typed struct writes before it exposes the payload to the harness.
const SHARED_ARRAY_HEADER = 16;
const POOL_IDLE = 11;

function heap() {
  const memory = globalThis.__escapeSab;
  if (!(memory instanceof SharedArrayBuffer)) throw new Error('ARV heap is not shared');
  return memory;
}

export function dataOffset(cell, length, stride) {
  const address = cell.$cell;
  if (!Number.isInteger(address) || address % 8 !== 0 || address < 16) {
    throw new Error('Invalid ARV cell address');
  }
  const [, storedLength, element] = new Int32Array(heap(), address, 4);
  const storedStride = element & 0xffff;
  if (storedLength !== length || storedStride !== stride) {
    throw new Error(`ARV layout mismatch: length ${storedLength}, stride ${storedStride}`);
  }
  return address + SHARED_ARRAY_HEADER;
}

export function payloadAt(offset, fields) {
  return new Float64Array(heap(), offset, fields);
}

export function heapView(offset) {
  return new Int32Array(heap(), offset, 2);
}

export async function awaitIdle(workers) {
  if (!workers) return;
  const view = new Int32Array(heap(), POOL_IDLE * 4, 1);
  const deadline = performance.now() + 5000;
  while (Atomics.load(view, 0) < workers) {
    if (performance.now() > deadline) throw new Error('ARV workers did not become idle');
    await new Promise(resolve => setTimeout(resolve, 0));
  }
}
