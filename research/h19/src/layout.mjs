// Diagnostics for the npm 0.2.0 ABIs. The measured kernels use public APIs.
export async function beginLayout(mode) {
  if (mode === 'arv') {
    const { heapStats } = await import('../runtime/threads/threads.js');
    return { before: heapStats(), heapStats };
  }
  if (mode === 'structs') {
    const { heapStats } = await import('../runtime/structs/index.js');
    const { addrArray, elem, layout } = await import('../runtime/structs/emit.js');
    const heap = await import('../runtime/structs/heap.js');
    const fields = layout(['x', 'y', 'vx', 'vy'], [0, 1, 2, 3]);
    return { before: heapStats(), heapStats, addrArray, elem, fields,
      heap };
  }
  return {};
}

export function inspectLayout(mode, state, rows, capacity, input) {
  if (mode === 'objects') {
    if (!Array.isArray(rows) || rows.length !== capacity ||
        Object.keys(rows[0]).join(',') !== 'x,y,vx,vy') throw new Error('Unexpected JS row shape');
    return { storage: 'JS array and ordinary objects', logicalBytes: capacity * 32, exactBytes: null };
  }
  if (mode === 'typed') {
    if (!(rows.buffer instanceof SharedArrayBuffer) || rows.byteLength !== capacity * 32) {
      throw new Error('Unexpected manual SAB view');
    }
    return { storage: 'packed f64 AoS', logicalBytes: capacity * 32, totalBytes: rows.byteLength,
      strideBytes: 32, fieldOffsets: [0, 8, 16, 24] };
  }
  if (mode === 'arv') {
    const heap = globalThis.__escapeSab;
    const header = rows; // The compiler passes an unboxed array address to each kernel.
    const [, storedLength, element] = new Int32Array(heap, header, 4);
    if (!(heap instanceof SharedArrayBuffer) || !Number.isInteger(header) || header <= 0 || header % 8 ||
        storedLength !== capacity || (element & 0xffff) !== 40) {
      throw new Error('Unexpected @arv/threads array header');
    }
    const fieldOffsets = [8, 16, 24, 32];
    const data = new Float64Array(heap, header + 16, 5 * capacity);
    for (let i = 0; i < capacity; i++) {
      for (let k = 0; k < 4; k++) {
        if (data[5 * i + k + 1] !== input[4 * i + k]) throw new Error('Unexpected ARV field offset');
      }
    }
    const after = state.heapStats();
    return { storage: 'inline typed f64 array of structs', logicalBytes: capacity * 32,
      totalBytes: 16 + 40 * capacity, heapCapacity: heap.byteLength, arrayHeaderBytes: 16,
      strideBytes: 40, fieldOffsets, heapHighWaterDelta: after.heapBytes - state.before.heapBytes,
      allocatorBlocksDelta: after.allocated - state.before.allocated };
  }
  const { F64, I32, sizeAt, SAB } = state.heap;
  const address = state.addrArray(rows);
  if (!(SAB instanceof SharedArrayBuffer) || address < 0 || I32[(address >> 2) + 1] !== capacity) {
    throw new Error('Unexpected @arv/structs array header');
  }
  const fieldOffsets = [24, 40, 56, 72];
  const arrayBlockBytes = sizeAt(address - 8);
  let recordBytes = 0;
  for (let i = 0; i < capacity; i++) {
    const pointer = state.elem(address, i, state.fields);
    if (pointer < 0 || (I32[(address + 16 + i * 16) >> 2] & ~7) !== pointer || sizeAt(pointer - 8) !== 88) {
      throw new Error('Unexpected @arv/structs row or reference slot');
    }
    recordBytes += sizeAt(pointer - 8);
    for (let k = 0; k < 4; k++) {
      if (F64[(pointer + fieldOffsets[k]) >> 3] !== input[4 * i + k]) {
        throw new Error('Unexpected @arv/structs field offset');
      }
    }
  }
  if (arrayBlockBytes !== 24 + 16 * capacity) throw new Error('Unexpected @arv/structs array block size');
  const after = state.heapStats();
  return { storage: 'shared array reference slots and separate typed records', logicalBytes: capacity * 32,
    totalBytes: arrayBlockBytes + recordBytes, heapCapacity: SAB.byteLength, arrayBlockBytes,
    referenceSlotBytes: 16, recordBlockBytes: 88, fieldOffsets,
    heapUsedDelta: after.used - state.before.used, collectionsDelta: after.collections - state.before.collections };
}
