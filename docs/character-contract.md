# @voxkera/engine-recipe

Renderer-independent recipe contracts. Existing Building v3 recipes are unchanged.
Character v1 is an initial bounded contract, not a general sculpting language.

## Character v1

```ts
import { loadCharacterRecipe, characterRecipeJsonSchema } from '@voxkera/engine-recipe';
const result = loadCharacterRecipe(jsonText);
if (!result.ok) console.error(result.errors); // JSON pointer, code, message
const schema = characterRecipeJsonSchema(); // structural JSON Schema 2020-12
```

`validateCharacterRecipe(unknown)` additionally checks IDs, hierarchy cycles, palette
and animation references, key ordering and cumulative work limits. JSON Schema alone
does not prove these semantic conditions. Compilation in `@voxkera/voxel-core` also
checks the actual generated-cell budget and empty rasterizations.

Coordinates: X-right, Y-up, +Z character-forward. Geometry, pivots and sockets use
absolute model-grid coordinates; integer positions are voxel centres. Box min/max
are inclusive. Ellipsoids include integer centres inside the normalized radius.
Parts keep their own cells; overlapping shapes inside one part use last color wins.
No implicit merging of separate limbs. Parent order in the input does not matter.

Clips use seconds and relative-to-rest YXZ Euler radians in [X,Y,Z] tuples (Babylon
yaw/pitch/roll, not an XYZ composition). Translation offsets are
model-grid units. Linear rotation interpolation is component-wise, not shortest-arc
quaternion interpolation. Step holds the previous key; before/after a track's key
range its endpoint is held. Looping time wraps at duration; nonlooping time clamps.
Negative elapsed time clamps to zero. The renderer resets untracked parts to rest
when sampling another clip. The player adds fades, interruption and explicit marker
notifications; it never applies gameplay hits. No blend tree, IK or root motion.

Budgets may tighten the host ceilings, never raise them. Candidate cells count every
shape's bounding lattice before voxel allocation, including overlaps. Voxel counts
sum unique cells per part, not unique cells across the whole character.
Meshing cells sum whole per-part AABB volumes: sparse, distant shapes cannot bypass
limits by forcing a huge empty greedy-meshing sweep.

Unknown fields are rejected rather than ignored. There are deliberately no arbitrary
rotations of source shapes, scripts, external models or URLs in this version.
RGB palette data supplies vertex color; optional palette surface channels carry
emission and specular independently. There is no texture/PBR authoring in this format.
Review features/views describe human/agent inspection targets, not approval results.

## Reproducible example

Build workspace packages, then:

```sh
npx tsx scripts/validate-character-asset.ts tests/fixtures/warden.json
npx tsx scripts/validate-character-asset.ts --schema
npx tsx tests/smoke-character-assets.ts
npm --workspace @voxkera/example-character run dev -- --port 5184
```

Open `http://127.0.0.1:5184/`. Edit JSON, validate/build, choose a clip and
review front/side/back/three-quarter views. Invalid edits preserve the previous good
preview. This tests public packages without importing Tower client/gameplay code.

## Agent authoring

For the ordinary-chat workflow, portable prompt, import/export and revision
feedback, see [Characters from an ordinary chat](chat-authoring.md).

The packaged [tower-assets skill](../packages/engine-recipe/skills/tower-assets/SKILL.md) includes a portable
contract reference and a validated starter asset. It does not require another skill,
Tower's client or an external model file. Public `createCharacterAssetTemplate`
shares meshed geometry/materials; closing it preserves live instances until disposal.
