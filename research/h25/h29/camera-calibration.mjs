import { cameraFrame, sphereIntersects } from './grouping.mjs';

export const samplingTicks = (frames, count = 9) =>
  Array.from({ length: Math.min(frames, count) }, (_, index) => Math.round(index * (frames - 1) / Math.max(1, count - 1)));

export function calibratedFrame(data, settings, scale) {
  const basis = cameraFrame(data, { ...settings, visibility: 1 });
  const w = (basis.right - basis.left) * .5 * scale, h = (basis.top - basis.bottom) * .5 * scale;
  const { centerX, centerY, near, far } = basis;
  const viewProjection = new Float32Array([1 / w, 0, 0, 0, 0, 1 / h, 0, 0,
    0, 0, 1 / (far - near), 0, -centerX / w, -centerY / h, -near / (far - near), 1]);
  return { centerX, centerY, near, far, viewProjection, left: centerX - w, right: centerX + w,
    bottom: centerY - h, top: centerY + h };
}

export function visibleIds(data, camera) {
  const ids = [];
  for (let row = 0; row < data.count; row++) if (sphereIntersects(data.bounds, row, camera)) ids.push(data.idsByRow[row]);
  return ids;
}

/** Geometry only. Call once before any timed or instrumented renderer work. */
export function calibrateVisibility(data, { visibility = .25, aspect = 1.6, motion = 'pan', frames = 48 } = {}) {
  const settings = { visibility, aspect, motion, frames };
  const ticks = samplingTicks(frames);
  const evaluate = scale => {
    const fractions = ticks.map(tick => visibleIds(data, calibratedFrame(data, { ...settings, tick }, scale)).length / data.count);
    const sorted = fractions.toSorted((a, b) => a - b);
    return { scale, fractions, min: sorted[0], median: sorted[Math.floor(sorted.length / 2)], max: sorted.at(-1) };
  };
  let lo = .01, hi = 3.2;
  let best = evaluate(1);
  for (let i = 0; i < 22; i++) {
    const candidate = evaluate((lo + hi) / 2);
    if (Math.abs(candidate.median - visibility) < Math.abs(best.median - visibility)) best = candidate;
    if (candidate.median < visibility) lo = candidate.scale;
    else hi = candidate.scale;
  }
  return { ...settings, ticks, ...best, targetError: best.median - visibility };
}

