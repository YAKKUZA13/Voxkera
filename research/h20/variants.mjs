import assert from 'node:assert/strict';

export function replaceOnce(source, before, after) {
  assert.equal(source.split(before).length, 2, `Expected one pinned runtime site: ${before}`);
  return source.replace(before, () => after);
}

export function inspectionRuntime(source) {
  let result = replaceOnce(source, '  NUDGE = !!opts.nudge;', '  NUDGE = !!opts.nudge;\n  h20Gate = opts.h20Gate;');
  const idleStart = '      p = Atomics.load(I32, C_PENDING);\n      if (p === 0) {\n        done();';
  result = replaceOnce(result, idleStart, `${idleStart}
        if (h20Gate && Atomics.load(h20Gate, 0) !== 0) {
          asleep();
          await new Promise(resolve => setTimeout(resolve, 20));
          wake(C_THREADS + workerTid() * T_ENTRY);
          continue;
        }`);
  return result + `
let h20Gate;
export function h20Inspection(enabled) {
  Atomics.store(globalThis.h20Gate, 0, Number(enabled));
  if (enabled) Atomics.notify(I32, C_PENDING);
}
`;
}

export function inspectionBrowser(source) {
  return replaceOnce(source, 'w.postMessage({sab, opts: {check, nudge: true}});',
    'w.postMessage({sab, opts: {check, nudge: true, h20Gate: globalThis.h20Gate}});');
}

export function runtimeVariant(source, mode) {
  const str = '  strAddr.set(s, [a, serial]);';
  const addr = '  addrStr.set(a, [s, serial]);';
  const condition = 'if (addrStr.size >= 1 << 14) {';
  if (mode === 'bounded') return replaceOnce(source, condition, 'if (addrStr.size >= 1 << 14 || strAddr.size >= 1 << 14) {');
  if (mode === 'str-off') return replaceOnce(source, str, '');
  if (mode === 'addr-off') return replaceOnce(replaceOnce(source, addr, ''), condition, 'if (strAddr.size >= 1 << 14) {');
  if (mode === 'both-off') return replaceOnce(replaceOnce(source, str, ''), addr, '');
  throw new Error(`Unknown runtime cache profile ${mode}`);
}

export function workloadVariant(source, mode) {
  if (mode === 'anchor') return source;
  const marker = /function marker\(id\s*\) \{\r?\n[^\n]+\n\}/u;
  assert.match(source, marker);
  const value = mode === 'numeric' ? "''" : mode === 'repeat' ? "'h20:' + 'r'.repeat(76)" :
    "'h20:' + (id + 1_000_000_000).toString().padStart(10, '0') + 'u'.repeat(66)";
  let code = source.replace(marker, `function marker(id) { return ${value}; }`);
  if (mode === 'local') {
    code = replaceOnce(code, '__storeStr((entry >> 2) + 4, marker(id));',
      "const token = marker(id); if (token.length !== 80 || !token.startsWith('h20:')) throw new Error('Bad local string');");
    code = replaceOnce(code, '__strAt(__I32[(entry >> 2) + 4]) !== marker(id)', '__I32[(entry >> 2) + 4] !== 0');
  }
  return code;
}
