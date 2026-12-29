// Report detached volumes including ones sharing the same rigid part.
// Compiled v1 coordinates are in [-256,256]. Padding between axes prevents
// opposite edges of the grid from appearing adjacent.
export function inspectContacts(character) {
  const row = 1024,
    plane = row * row;
  const occupied = new Map();
  function visit(part) {
    for (const { x, y, z } of part.voxels) {
      const key = x + y * row + z * plane;
      if (!occupied.has(key)) occupied.set(key, { x, y, z, part: part.name });
    }
    part.children.forEach(visit);
  }
  visit(character.root);
  const size = occupied.size;
  const components = [];
  for (const key of occupied.keys()) {
    const stack = [key],
      parts = new Set();
    const min = [Infinity, Infinity, Infinity],
      max = [-Infinity, -Infinity, -Infinity];
    let cells = 0;
    while (stack.length) {
      const k = stack.pop();
      const v = occupied.get(k);
      if (!v) continue;
      occupied.delete(k);
      cells++;
      parts.add(v.part);
      [v.x, v.y, v.z].forEach((c, i) => {
        min[i] = Math.min(c, min[i]);
        max[i] = Math.max(c, max[i]);
      });
      for (const d of [-1, 1, -row, row, -plane, plane])
        if (occupied.has(k + d)) stack.push(k + d);
    }
    components.push({ cells, min, max, parts: [...parts] });
  }
  components.sort((a, b) => b.cells - a.cells);
  return {
    components: components.length,
    largestFraction: size ? components[0].cells / size : 0,
    largestDetached: components.slice(1, 6),
  };
}
