# Local edits to a rigid part

**Chat or a copied skill without the compiler.** Follow the portable prompt for one
complete CharacterRecipeV1. Approximate curved forms with overlapping boxes or
ellipsoids. If editable curves are essential, explain the missing local compiler.
Never pretend to have baked or checked an asset.

**Voxkera checkout.** Use Node 24 with installed dependencies and built packages.
Keep a byte-exact copy of the base V1. The local geometry source is private to
this checkout. It is separate from CharacterDesignV1/V2, Building v3, review
projects and the runtime V1. These commands run at the repository root.

```sh
set -eu
cli=research/geometry/cli.mjs
base=tests/fixtures/warden.json
dir=$(mktemp -d)
node "$cli" bind "$base" upperArmR 0 1 > "$dir/bound.json"
cp research/geometry/modifiers/spikes.json "$dir/edit.json"
node "$cli" estimate "$base" "$dir/edit.json"
node "$cli" bake "$base" "$dir/edit.json" "$dir/baked.json"
node "$cli" compare "$base" "$dir/edit.json" "$dir/baked.json"
```

The existing spikes example is already bound to this base and range. For a new
model, edit the bind output instead. Keep its two hashes and zero-based range.
Describe the replacement in operations. A changed base needs a fresh binding and
a deliberate review of the range. Never overwrite the base or patch hashes by hand.

- Use absolute, right-handed model coordinates. Pick colors from the base.
  Extend a selected shape with a CSG union if it should remain visible.
  selected references the original range of this same part only.
- Inspect the checked-in examples under research/geometry. Use queen/hook.json
  for Sweep along [x,y,z,radius] knots and Extrude of a polygon over an inclusive
  interval. Use modifiers/ribs.json for Revolve of [radius,height] around an axis
  and Loft between matching vertex rings. Keep winding consistent and use start
  to align ring vertices. Use modifiers/arcade.json for CSG and linearArray.
  Use modifiers/knight.json for mirror and nested inputs.
- Union takes right paint on overlap. Difference and intersection keep left paint.
  Later roots and array copies win. Mirror reflects through the integer coordinate
  at on axis. Counts include the original. Circular arrays cover a full turn.
  Inspect thin edges at non-cardinal angles for changed occupancy or gaps.
- Define parameters at the edit root, e.g. `[{"id":"copies","type":"integer","min":1,"max":4,"value":2}]`.
  A numeric slot in operations can use `{"param":"copies"}`. Use number only for
  knot components. Supply data only. No formulas, arbitrary code, bend or twist.
- Keep within 65,536 edit characters, depth 8, 32 expanded nodes, 250,000
  candidates and 2,000,000 checks. Check available boxes in estimate. A successful
  estimate can still fail bake. For ShapeBudget narrow the replacement or revise
  the shape. Keep the existing 64 shapes per part, 128 parts and recipe budgets.
- Require exact compare. Check contacts, socket motion and any new silhouette in
  the game before judging the result. Keep this evidence separate from approval.

## Studio

Import the exact base V1. Under Source → Geometry load the CLI edit or choose
a part and create a draft. Edit parameters or JSON, check cost and apply. Global
Undo and Redo restore committed geometry. Save editable source contains both
base and edit. Open Studio source starts a new review and recomputes the result.
Save CLI edit needs the original base separately. Bake V1 yields the exact CLI
representation. Export JSON saves the current Studio recipe, which can have
different formatting. Save editable source before other V1 edits or switching
assets. Ordinary V1 edits detach the procedural source. Undo restores it while
history retains that revision.
