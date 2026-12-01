// A JS consumer outside the checker's TypeScript project. It needs a handle.
export function applyOpaque(row) {
  row.value += row.step;
  return row.value;
}
