import { compileCharacterAsset, computeGreedyGeometry } from '@voxkera/voxel-core';
import { geometryVariant, owlSource } from './h29/grouping.mjs';
import { proxyGeometry } from './fixture.mjs';

export function makeGeometryProvider(owlText) {
  if (!owlText) return proxyGeometry;
  const compiled = compileCharacterAsset(JSON.parse(owlText));
  if (!compiled.ok) throw new Error(JSON.stringify(compiled.errors));
  const positions = [], indices = [];
  function visit(part) {
    const mesh = computeGreedyGeometry(part.voxels, false);
    const base = positions.length / 3;
    for (const component of mesh.positions) positions.push(component);
    for (const index of mesh.indices) indices.push(base + index);
    for (const child of part.children) visit(child);
  }
  visit(compiled.asset.character.root);
  const elements = Uint32Array.from(indices);
  return geometryId => {
    const { scaleX, scaleZ } = geometryVariant(geometryId);
    const factors = [scaleX, 1, scaleZ];
    return { positions: Float32Array.from(positions, (value, index) => {
      const axis = index % 3;
      return (value - owlSource.pivot[axis]) * factors[axis] / owlSource.height;
    }), indices: elements };
  };
}
