# CharacterDesignV2 in a Voxkera checkout

Use this workflow to add articulated features, control detail costs or review
a boss in PathOfBydlo. Hand the game the resulting CharacterRecipeV1 only.
Keep the input, targets and evidence editable in separate files.

## Author

Read [the V1 workflow](character-design.md) for the base and
[the V2 input schema](character-design-v2.schema.json) for the wrapper.
Use kind "character-design", formatVersion 2, base (a complete V1 design),
geometry (an array, possibly empty), and optional detail. Assemble a working
example from the repository root after the package build.

```sh
node --input-type=module <<'JS'
import fs from 'node:fs';
const read = f => JSON.parse(fs.readFileSync('skills/voxkera-assets/assets/design/'+f+'.json'));
const design = {
  kind: 'character-design', formatVersion: 2, base: read('geometry/kite'),
  geometry: read('geometry/profiles'), detail: {profile:'balanced', silhouette:0}
};
fs.writeFileSync('kite-v2.json', JSON.stringify(design,null,2), {flag:'wx'});
JS
npm run design:boss -- kite-v2.json kite-recipe.json
```

- Start with the observed identity features. Choose shapes from
  [these examples](../assets/design/geometry/profiles.json). Use scythe for a
  curved cutting edge, claw for a hooked tip, pauldron for an arched shoulder,
  armor for stacked plates, wing for feathers, chain for linked rings and
  skull for a mask. Attach at an occupied cell relative to the owner's pivot.
  Use pair on side a to mirror onto side b. Each shape moves with its owner.
- Choose readable, balanced or rich. Override silhouette, surface, ornament
  and materials independently with integer levels 0–2. If custom blades
  already define the outline, start with silhouette 0 to avoid doubling it.
  Check that chest and belt plates leave room for the waist to narrow.
  Inspect report.detail.attempts, applied and inactive. The budget retry
  reduces secondary decoration and surface relief. It keeps explicit
  attachments and the requested silhouette. Reduce expensive geometry
  yourself if no candidate fits. Use geometry [] and omit detail for V1 parity.
- Freeze a plan and annotate a visible feature before trying improvements.
  Record the source and camera assumptions. [This target](../assets/design/visual/moth.target.json)
  illustrates the region format. Define your own regions for another model.
  Use minimum for paired blade visibility, ratio for chest vs belt width.
  Set the corresponding limb or waist edit and one to three steps.
  Keep guards for other views, negative space and motion. The current arena
  mask assumes neutral steel against the red glacier telegraph.

## Review and replay

Use the local PathOfBydlo boss review checkout in ARPG_ROOT and a new folder.

```sh
npm run design:boss -- --review boss-v2.json plan.json target.json new-review
npm run design:boss -- --verify new-review
```

Save the printed resultSha256 outside the run directory. For a pinned replay
append it to the verify command. The review saves source-v2.json, the selected
design-v2.json, result.json and review/recipe.json with frames and decision
history under review/. A successful replay verifies the recorded outcome,
including a failed goal. Inspect goalMet. Review exit 0 means the numeric goal
was met, 1 means attempts were exhausted, 2 means an input or execution error.
A guard failure on the initial render stops the run. Revise the design or
diagnose the camera before starting a separate run. Preserve rejected outputs.
Check readability in motion and seek independent judgement of likeness.
