# Portable contract and public API

Use the version installed by the consuming project. The six `@voxkera/*` packages
have a public MIT-licensed 0.1.0 baseline. New APIs in the working tree require a
subsequent release or locally packed candidate; do not assume npm 0.1.0 has them.

```ts
import { loadCharacterRecipe, characterRecipeJsonSchema } from '@voxkera/engine-recipe';
import { compileCharacterAsset } from '@voxkera/voxel-core';
import { createCharacterAssetTemplate } from '@voxkera/voxel-babylon';

const loaded = loadCharacterRecipe(jsonText);
if (!loaded.ok) throw new Error(JSON.stringify(loaded.errors));
const compiled = compileCharacterAsset(loaded.recipe);
if (!compiled.ok) throw new Error(JSON.stringify(compiled.errors));
const template = createCharacterAssetTemplate(scene, compiled.asset);
const actor = template.instantiate();
const firstClip = compiled.asset.recipe.clips[0];
if (firstClip) actor.play(firstClip.id, { fadeSeconds: 0.15 });
const events = actor.advance(1 / 60);
// Events: started / marker / interrupted / completed. No side effects are applied.
actor.stop(); // rest pose
actor.dispose(); template.dispose();
```

Assets without clips, including equipment, are valid: do not call play on them.
`actor.parts` and `actor.sockets` are readonly maps of Babylon transform nodes.
`actor.sampleClip(id, seconds)` is a preview seek with no event replay.
`actor.attach(socketId, child.root, modelScale, child.sockets.get('grip'))` returns
a detach callback. Part IDs and socket IDs need not be humanoid joint names.

Get the complete current structural schema with:

```sh
node --input-type=module -e "import {characterRecipeJsonSchema} from '@voxkera/engine-recipe'; console.log(JSON.stringify(characterRecipeJsonSchema(),null,2))"
```

In the Voxkera checkout, run `npm run build`, then
`npm --workspace @voxkera/example-character run dev`. Open Vite's printed URL.
The editor offers humanoid, nonhumanoid and equipment fixtures, named-part picking,
socket inspection, grip alignment, exploded views, manual seeks, fades/events and
four review cameras. Its Create with a chat section downloads context and revision
feedback; recipe import/export needs no repository access in the authoring chat.
The standalone editor uses WebGL. Tower's separate lab has an opt-in WebGPU
experiment; never describe the standalone editor as a WebGPU or device test.

On a locally built candidate, `createCharacterAuthoringPrompt('asset description')`
returns portable context including the generated schema. In the checkout,
`npm run author:character -- --brief "asset description"` writes the prompt,
schema and starter into `artifacts/character-authoring`. This operation does not
call a model, send a message or validate a newly authored asset.

Root object fields: `formatVersion`, `kind`, `id`, `palette`, `parts`, `sockets`,
`clips`, `budget`, `quality`. Unknown keys are errors. Optional surface properties:
`emissive: [r,g,b]`, `emissiveStrength: 0..4`, `specular?: [r,g,b]`.
Clip duration is 0.001..60 seconds. Events may share a timestamp but must be ordered.
Transitions freeze the outgoing displayed pose and fade toward the advancing new
clip; interruption captures the current displayed blend. This is not a live
two-clip crossfade, IK, or root motion. At most 1024 events per advance by default;
overflow fails before clock/state advancement instead of dropping markers.
