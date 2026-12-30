import assert from 'node:assert/strict';
import { compileCharacterAssetText } from '@voxkera/voxel-core';

// Independent rest-space check after V1 import. No other rigid part may
// fill a ray through the opening. The rim must exist on the edited part.
export function checkOpening(name, text) {
  const { asset } = compileCharacterAssetText(text);
  const [part, lo, hi, half] = {
    helmet: ['head', 16, 17, 1],
    knight: ['helmet', 69, 70, 3],
    arch: ['ornament', 5, 13, 3],
  }[name];
  const blocked = new Set(),
    rim = new Map();
  function visit(p) {
    for (const { x, y, z, material } of p.voxels) {
      blocked.add(x + ',' + y);
      if (p.name === part) rim.set([x, y, z].join(','), asset.recipe.palette[material].id);
    }
    p.children?.forEach(visit);
  }
  visit(asset.character.root);
  let rays = 0;
  for (let y = lo; y <= hi; y++) {
    const width = name === 'arch' && y > 10 ? Math.floor(Math.sqrt(9 - (y - 10) ** 2)) : half;
    for (let x = -width; x <= width; x++) {
      assert(!blocked.has(x + ',' + y), name + ' blocked at ' + x + ',' + y);
      rays++;
    }
    for (const x of [-width - 1, width + 1])
      assert(rim.has([x, y, 0].join(',')), name + ' missing side');
  }
  for (const y of [lo - 1, hi + 1]) assert(rim.has([0, y, 0].join(',')), name + ' missing cap');
  if (name === 'arch') {
    assert.equal(rim.get('4,6,2'), 'bronze');
    assert.equal(rim.get('4,6,1'), 'stone');
  }
  return rays;
}
