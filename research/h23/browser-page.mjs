import { createWebGpu } from '../v14/webgpu.mjs';
import { compareHeightfield, compareHeightRaster, referenceHeightfield, scalarHeightfield } from './heightfield.mjs';

const canvas = document.querySelector('canvas');

window.runH23Heightfield = async ({ side, seeds, resident }) => {
  const candidate = await createWebGpu(canvas, side, resident);
  if (!candidate) return { status: 'unsupported', reason: 'navigator.gpu.requestAdapter() returned no adapter' };
  try {
    const rows = [];
    for (const seed of seeds) {
      const input = { side, seed };
      try {
        const expected = referenceHeightfield(input);
        compareHeightfield(input, scalarHeightfield(input), expected);
        const actual = await candidate.audit(seed);
        const shape = compareHeightfield(input, actual, expected);
        if (resident) compareHeightRaster({ ...input, width: canvas.width, height: canvas.height }, actual.pixels, expected);
        rows.push({ ...input, status: 'pass', ...shape });
      } catch (error) {
        rows.push({ ...input, status: 'fail', kind: error.kind, detail: error.detail, message: error.message });
      }
    }
    return { status: 'tested', adapter: candidate.detail, rows, errors: candidate.errors };
  } finally { candidate.dispose(); }
};
