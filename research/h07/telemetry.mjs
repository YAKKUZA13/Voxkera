function replaceOnce(source, before, after) {
  const index = source.indexOf(before);
  if (index < 0 || source.indexOf(before, index + before.length) !== -1) {
    throw new Error('The pinned allocator layout changed');
  }
  return source.slice(0, index) + after + source.slice(index + before.length);
}

export function instrument(source) {
  source = source.replaceAll('\r\n', '\n');
  source = replaceOnce(
    source,
    "const COUNTERS = ['threads', 'blocksAllocated', 'blocksFreed', 'deferred'];",
    "const COUNTERS = ['threads', 'blocksAllocated', 'blocksFreed', 'deferred', 'liveBlockBytes', 'successfulAllocations'];",
  );
  source = replaceOnce(source, 'const LC = new Int32Array(COUNTERS.length);',
    'const LC = new Int32Array(COUNTERS.length);\nconst N_LIVE_BYTES = 4, N_SUCCESS = 5;');
  source = replaceOnce(source, '  if (p === 0) return $alloc(bytes); // fresh memory is zero\n  if (zero) I32.fill(0, p >> 2, (p + bytes) >> 2);',
    '  if (p === 0) p = $alloc(bytes); // fresh memory is zero\n  else if (zero) I32.fill(0, p >> 2, (p + bytes) >> 2);\n  LC[N_LIVE_BYTES] += bytes;\n  LC[N_SUCCESS]++;');
  source = replaceOnce(source, '  count(N_BFREE);', '  count(N_BFREE);\n  LC[N_LIVE_BYTES] -= bytes;');
  source = replaceOnce(source, '    pending: pendingCount(),',
    '    pending: pendingCount(),\n    liveBlockBytes: Atomics.load(I32, C_CNT + N_LIVE_BYTES) + LC[N_LIVE_BYTES],\n    successfulAllocations: Atomics.load(I32, C_CNT + N_SUCCESS) + LC[N_SUCCESS],');
  return source;
}
