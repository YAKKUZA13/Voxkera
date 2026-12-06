import { createHash } from 'node:crypto';
import { calibrateVisibility, calibratedFrame, visibleIds } from './camera-calibration.mjs';
import { createGrouping, updateTransforms } from './grouping.mjs';
import { applyDepthOverlap } from './protocol.mjs';

/** Hash the complete matched visibility and transform-update trajectory outside trial timing. */
export function caseTrajectory(spec, { frames, viewport, sourceHash }) {
  const aspect = viewport.width / viewport.height;
  const data = createGrouping(spec);
  if (spec.overlap) applyDepthOverlap(data);
  const config = calibrateVisibility(data, { ...spec, aspect, frames });
  const hash = createHash('sha256');
  hash.update(JSON.stringify({ spec, config, viewport, frames, sourceHash, geometries: data.geometries, materials: data.materials }));
  const addArray = view => hash.update(Buffer.from(view.buffer, view.byteOffset, view.byteLength));
  for (const array of [data.idsByRow, data.groupByRow, data.zoneByRow, data.matrices, data.bounds]) addArray(array);
  const matrices = data.matrices.slice();
  const visibility = Array.from({ length: frames }, (_, tick) => {
    const frame = calibratedFrame(data, { ...config, tick }, config.scale);
    const visible = visibleIds(data, frame);
    addArray(frame.viewProjection);
    addArray(Uint32Array.of(visible.length));
    addArray(Uint32Array.from(visible));
    const changed = updateTransforms(data, matrices, tick, spec.update);
    addArray(changed);
    for (const row of changed) addArray(matrices.subarray(row * 16, row * 16 + 16));
    return visible.length / data.count;
  }).sort((a, b) => a - b);
  return { ...config, caseDigest: hash.digest('hex'), realized: { min: visibility[0],
    median: visibility[Math.ceil(visibility.length * .5) - 1], max: visibility.at(-1) } };
}
