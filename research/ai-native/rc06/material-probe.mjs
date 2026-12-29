import { NullEngine } from '@babylonjs/core/Engines/nullEngine.js';
import { Scene } from '@babylonjs/core/scene.js';
import { readFileSync } from 'node:fs';
import {
  compileCharacterAsset,
  createCharacterLodTemplate,
  createPackedCharacterBatch,
  createCharacterAssetTemplate,
  createRigidCharacterTemplate,
} from '@voxkera/voxel-babylon';
const engine = new NullEngine(),
  scene = new Scene(engine);
engine.getCaps().instancedArrays = true;
const { asset } = compileCharacterAsset(JSON.parse(readFileSync('tests/fixtures/warden.json')));
for (const mode of ['classic', 'compact', 'lod']) {
  const template =
    mode === 'classic'
      ? createCharacterAssetTemplate(scene, asset)
      : mode === 'lod'
        ? createCharacterLodTemplate(scene, asset, { compactMaterials: true }).template
        : createRigidCharacterTemplate(scene, asset, [], { compactMaterials: true }).template;
  const options = { capacity: 2, highlight: { all: { tint: [1, 0.5, 0.5] } } };
  function sample(batch, highlight) {
    const h = batch.spawn(0, 0, 0);
    batch.setHighlighted(h, highlight);
    batch.sync();
    const m = batch.meshes.find((m) => m.isEnabled() && m.thinInstanceCount).material
      .subMaterials[0];
    const result = { alpha: m.alpha, emission: m.emissiveColor.asArray() };
    batch.release(h);
    batch.sync();
    return result;
  }
  const batch = createPackedCharacterBatch(template, options);
  template.setMaterialOverrides({ all: { emissive: [1, 0, 0], emissiveStrength: 1 } });
  const second = createPackedCharacterBatch(template, options);
  const translucent = createPackedCharacterBatch(template, {
    capacity: 2,
    highlight: { all: { alpha: 0.4 } },
  });
  console.log(
    JSON.stringify({
      mode,
      normal: sample(batch, false),
      oldHit: sample(batch, true),
      newHit: sample(second, true),
      translucent: translucent && sample(translucent, true),
    }),
  );
  for (const b of [batch, second, translucent]) b?.dispose();
  template.dispose();
}
scene.dispose();
engine.dispose();
