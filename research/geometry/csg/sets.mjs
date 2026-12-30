// Null denotes an empty bounding box. A disjoint intersection still pays
// for both children, including any intermediate maps they produced.
export function volume(box) {
  return box ? box.min.reduce((size, v, i) => size * Math.max(0, box.max[i] - v + 1), 1) : 0;
}
export function bounds(op, a, b) {
  if (op === 'difference') return a;
  if (!a || !b) return op === 'union' ? (a ?? b) : null;
  const union = op === 'union';
  const result = {
    min: a.min.map((v, i) => (union ? Math.min : Math.max)(v, b.min[i])),
    max: a.max.map((v, i) => (union ? Math.max : Math.min)(v, b.max[i])),
  };
  return volume(result) ? result : null;
}

// Each tree visit owns its maps, even for two reads of the same selection.
// Union writes the right material. The other operations only delete on the left.
export function combine(op, left, right) {
  if (op === 'union') {
    for (const [key, value] of right) left.set(key, value);
  } else {
    for (const key of left.keys()) if (right.has(key) === (op === 'difference')) left.delete(key);
  }
  return left;
}
