import { compareGeometry, contractId } from 'h23-voxel-faces';
import { colors } from '../../examples/terrain/src/world.ts';

const f32ToF64 = new Map([[0, 0], [1, 1]]);
for (const color of colors.slice(1)) {
  for (const tint of [0.38, 0.6, 1]) {
    for (const shade of [0.55, 0.72, 0.88, 1]) {
      for (const channel of color) {
        const value = channel * (tint * shade);
        const quantized = Math.fround(value);
        const previous = f32ToF64.get(quantized);
        if (previous !== undefined && Math.abs(previous - value) > 1e-12) {
          throw new Error('Ambiguous H24 Float32 palette canonicalization');
        }
        f32ToF64.set(quantized, value);
      }
    }
  }
}

function canonicalGeometry(geometry, packet) {
  if (!packet) return { geometry, maxRounding: 0 };
  let maxRounding = 0;
  const colors = Array.from(geometry.colors, channel => {
    const original = f32ToF64.get(channel);
    if (original === undefined) throw new Error(`Invalid H24 Float32 color ${channel}`);
    maxRounding = Math.max(maxRounding, Math.abs(original - channel));
    return original;
  });
  // V04 typed output uses Babylon winding. Undo exactly one ABI reversal
  // before the independent mesher-space orientation assertion.
  const indices = geometry.indices.slice();
  for (let i = 0; i < indices.length; i += 3) [indices[i + 1], indices[i + 2]] = [indices[i + 2], indices[i + 1]];
  return { geometry: { ...geometry, colors, indices }, maxRounding };
}

export function h24Audit(world, published, isPacket) {
  if (published.size !== world.ids.length) throw new Error('Incomplete H24 published region map');
  let quads = 0, unitFaces = 0, maxColorRounding = 0;
  for (const id of world.ids) {
    const value = published.get(id);
    if (!value) throw new Error(`Missing H24 region ${id}`);
    const mesh = canonicalGeometry(value.geometry, isPacket(value.geometry));
    const result = compareGeometry(world.prepare(id), mesh.geometry);
    quads += result.quads;
    unitFaces += result.unitFaces;
    maxColorRounding = Math.max(maxColorRounding, mesh.maxRounding);
  }
  return { contractId, regions: world.ids.length, quads, unitFaces, maxColorRounding, epoch: world.epoch };
}
