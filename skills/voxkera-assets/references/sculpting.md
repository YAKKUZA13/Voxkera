# Sculpting a detailed character in v1

Use this for a detailed boss, creature or hero. Respect a requested low-detail style or small production budget. A starter demonstrates syntax. Its grid resolution and number of shapes say nothing about the intended design.

## Plan the silhouette before generating

Trace paths visually from each attachment through its bends to the tip. Describe uncertain forms by their endpoints and gaps before naming them. Count **visible endpoints** even if the anatomy is ambiguous. Separate the body's height from its full surrounding frame. Mark where the head, hips and hanging tips lie relative to the lowest and highest points. Account for cropped weapons and foreshortening.

Save a small `form` object inside the intake sidecar before writing geometry. A supplied plan takes precedence. Estimate the visible width divided by height and pick several horizontal cuts where the reference has distinguishing openings, separate limbs or changes in width. Use ranges appropriate to perspective and uncertainty. Keep the original estimates for review. Here is a complete minimal intake for twin prongs above a solid base. Replace the example numbers with your own estimates.

```json
{"form":{"aspect":[0.75,0.95],"rows":[{"y":0.18,"span":[0.45,0.65],"runs":[1,1]},{"y":0.8,"runs":[2,2],"fill":[0.2,0.55]}]}}
```

- y runs from bottom 0 to top 1 of the full figure. Span is outer occupied width **divided by full height**. Runs count separate occupied intervals across the front projection. Fill is the occupied share of that row's span. Pick cuts away from isolated tips. Perspective, overlapping arms or tiny holes can change a count.
- For each major identity feature, record the intended part IDs, their depth order and a visible test. For instance, two prongs must leave a window through which the background shows. A name in quality.criticalFeatures alone cannot achieve this.
- Choose scale from the smallest important feature. A 3% wide relief needs roughly 100 cells of height for a dark border, face and highlight. A spread-out intricate boss may benefit from 100–160 cells of height. A solid bulky body can exhaust the budget much earlier. Estimate candidate cells and part bounding boxes before committing. Spend resolution on contours, depth and openings before ornament.

## Build volumes economically

For scripted work import [form.mjs](../scripts/form.mjs) by its path from your authoring file. These helpers emit plain shape arrays. Use different stations, colors and pivots for the actual figure.

```js
// Section = [along, across, z, full width, full depth] in absolute cells.
// A plated guard with a changing cross-section and relief on the front.
const guard = loft([[8,4,0,3,3],[14,5,1,7,5],[19,4,1,5,4]], 'iron',
                   {face:'steel',ridge:'gold'});
// Point = [x,y,z,full diameter]. A hooked tip that leaves a visible gap.
const hook = spine([[4,19,1,4],[6,24,1,3],[9,25,2,2],[11,22,3,1]], 'iron');
const otherHook = mirrorX(hook);
```

- Use loft along Y for a flared garment or a tapered leg. Use `{axis:'x'}` for a horizontal plate, with X first and Y second. Keep stations monotone along that axis. For fine oblique tips or direction changes use spine, which bridges diagonal steps. A thin diagonal loft may touch only at corners. Inspect its joins.
- Layer a recessed dark body, separate outer plates with thickness, then selective bevels or insets. Put a different treatment on the rear. Place near, middle and far appendages at different Z, leaving room for joints and motion. Check their attachment from the side. Repeat a motif at different scales. Avoid filling a designed gap with the back plate.
- Mirror geometry once, then vary endpoints or equipment where supported. Mirror absolute pivots separately. Anchor each moving chain at physical hinges. Put weapons under the gripping hand. For timed attacks put a key at the specified contact time and an impact notification if requested.
- Check array lengths. A helper can exceed 64 shapes. Simplify sections or divide at a seam using a rigid child that inherits its parent motion. Keep layers that overwrite one another in the same part. Distant pieces in one part waste meshing budget. Preserve headroom and never pad counts to suggest quality.

## Check the geometry budget while building

Before serializing a detailed draft, import [geometryCost](../scripts/geometry-cost.mjs)
and pass the generated parts and the public engine namespace.

```js
import * as engineRecipe from '@voxkera/engine-recipe';
const cost = geometryCost(parts, engineRecipe);
```

Inspect `oversized` and `largestBounds`. Compare candidateCells and meshingCells
against the recipe's own budgets. Large thin arcs can waste most of their
bounding box. Group sections by nearby positions along the same rigid segment.
Do not group far-apart ornaments just because they share a color. Preview
each seam after splitting, as overlap across parts changes color precedence.
Leave room for detail when sizing the first body volumes. The estimate assumes
well-formed draft shapes. The actual compiler checks sampled voxels and the
remaining schema constraints.

## Check the generated shape

After a successful public compile, call `inspectForm(compiled.asset.character, intake.form)` from the same helper. Save the result in the review sidecar. Address warnings by moving endpoints, changing cross-sections or opening gaps. Explain any intentional differences. In a single-attempt trial obey its repair rules and just report unresolved visual warnings. Never change the estimates to make a warning disappear.

Review each feature at game size and at three-quarter, side and rear views. Check actual color visibility, continuous supports, backs of plates, intersections and readable motion through anticipation, contact and recovery. The helper only checks the rest projection. A matching envelope can still hide the wrong anatomy. Follow the regular review workflow.

For project-specific constraints, optional top-level `gridHeight` and
`depthRatio` ranges in the intake set the expected voxel height and depth/height.
The repository command checks those ranges in addition to `form`. It returns
0 for a match, 1 for deviations, and 2 or higher for input or compile failures.
Use the report to pick a local correction. Avoid raising limits, adding isolated
extremities or filling negative space to hit a number.

[inspectContacts(compiled.asset.character)](../scripts/contacts.mjs) lists the
five largest detached groups by face contact at rest. Check their bounds and
part IDs, including geometry within a single rigid part. Connected geometry
can still separate in motion. An intentional floating ornament is acceptable.

If only cell or voxel budgets fail and a smaller grid is appropriate, import
[fitBudget](../scripts/fit-budget.mjs) and call
`fitBudget(recipe, compileCharacterAssetText)` with the public function from
`@voxkera/voxel-core`. It tests 100% down to 70% in two-point steps from the
original. It returns a separate draft on success. It scales pivots, socket
positions and translations together with geometry. Inspect rounding, gaps,
grid targets and game scale again. Preserve the original. Follow any trial
limits on retries, including internal compiler calls.
