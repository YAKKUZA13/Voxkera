import { precompileRuntimeModel } from '@voxkera/voxel-babylon';
import { readFileSync } from 'node:fs';
for (const n of [5, 6])
  for (const geometry of [undefined, { kind: 'lod' }])
    for (const mb of [8, 16]) {
      const src = readFileSync('research/ai-native/boss-lab/' + n + '-astra/first.json');
      const options = mb === 8 ? { geometry } : { geometry, maxModelBytes: mb << 20 };
      try {
        const { bytes } = await precompileRuntimeModel(src, options);
        console.log(n, geometry?.kind ?? 'base', mb, bytes.length);
      } catch (e) {
        console.log(n, geometry?.kind ?? 'base', mb, e.name, e.message);
      }
    }
