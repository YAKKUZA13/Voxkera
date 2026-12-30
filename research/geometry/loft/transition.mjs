// Moving points are affine in t. A vertex meets a non-incident segment AB
// iff (P-A) x (P-B) = 0 and (P-A) · (P-B) <= 0 at the same t.
const sub = ([x, y], [u, v]) => [x - u, y - v];
const cross = ([x, y], [u, v]) => x * v - y * u;
const dot = ([x, y], [u, v]) => x * u + y * v;
const polynomial = (op, u, du, v, dv) => [op(du, dv), op(du, v) + op(u, dv), op(u, v)];

// Sign of x + y sqrt(d), including equality at a tangency. Coefficients
// fit in Number on the bounded grid, products at the roots may not.
function sign(x, y, d) {
  if (!y || !d) return Math.sign(Number(x));
  if (!x || x > 0n === y > 0n) return y > 0n ? 1 : -1;
  const diff = x * x - y * y * d;
  return diff === 0n ? 0 : diff > 0n === x > 0n ? 1 : -1;
}

function touches([a, b, c], [u, v, w]) {
  if (!a && !b) {
    // Constant orientation. On the same line, test the interior minimum
    // of the dot product (both endpoints were already checked).
    return !c && u > 0 && v < 0 && -v < 2 * u && 4 * u * w <= v * v;
  }
  if (!a) {
    // Linear root -c/b. Evaluate after multiplying by b².
    if (c * b >= 0 || Math.abs(c) >= Math.abs(b)) return false;
    const [B, C, U, V, W] = [b, c, u, v, w].map(BigInt);
    return U * C * C - V * B * C + W * B * B <= 0n;
  }
  const discriminant = b * b - 4 * a * c;
  if (discriminant < 0) return false;
  const [n, den, d, U, V, W] = [-b * Math.sign(a), 2 * Math.abs(a), discriminant, u, v, w].map(
    BigInt,
  );
  // Roots (n ± sqrt(d))/den. Evaluate den² times the dot product exactly.
  for (const s of [-1n, 1n]) {
    if (sign(n, s, d) <= 0 || sign(n - den, s, d) >= 0) continue;
    if (sign(U * (n * n + d) + V * n * den + W * den * den, s * (2n * U * n + V * den), d) <= 0)
      return true;
  }
  return false;
}

// Starting from a simple contour, the first loss of simplicity requires
// either a collapsed edge or a vertex touching another edge.
export function transitionIssue(from, to) {
  const n = from.length;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n,
      a = sub(from[i], from[j]),
      b = sub(to[i], to[j]);
    if (!cross(a, b) && dot(a, b) < 0) return { code: 'CollapsedEdge', edge: i };
  }
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    for (let k = 0; k < n; k++) {
      if (k === i || k === j) continue;
      const u = sub(from[k], from[i]),
        v = sub(from[k], from[j]);
      const du = sub(sub(to[k], to[i]), u),
        dv = sub(sub(to[k], to[j]), v);
      if (touches(polynomial(cross, u, du, v, dv), polynomial(dot, u, du, v, dv)))
        return { code: 'LoftIntersection', edge: i, vertex: k };
    }
  }
}
