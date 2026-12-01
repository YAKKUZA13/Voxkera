function data(address, length, stride, integers) {
  const pointer = address?.$cell;
  if (!Number.isInteger(pointer) || pointer < 16 || pointer % 8) throw new Error('Invalid shared cell pointer');
  if (integers[(pointer >> 2) + 1] !== length || (integers[(pointer >> 2) + 2] & 0xffff) !== stride) {
    throw new Error('Unexpected shared array length or stride');
  }
  return pointer + 16;
}

export function inspectRaw(rowCell, linkCell, numberCell, capacity) {
  const heap = globalThis.__escapeSab;
  if (!(heap instanceof SharedArrayBuffer)) throw new Error('Expected the ARV shared heap');
  const integers = new Int32Array(heap);
  const floats = new Float64Array(heap);
  const rows = data(rowCell, capacity, 24, integers);
  const links = data(linkCell, capacity, 16, integers);
  const numbers = data(numberCell, capacity, 8, integers);
  for (let i = 0; i < capacity; i++) {
    if (integers[(links >> 2) + i * 4 + 2] !== rows + i * 24) {
      throw new Error(`Invalid child pointer at ${i}`);
    }
  }
  return { integers, floats, rows, links, numbers, capacity };
}
