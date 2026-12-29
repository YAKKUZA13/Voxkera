# CharacterDesignV1 for an articulated boss

Use this repository-only path for an upright armoured or robed fantasy boss.
The source is editable design data. Import only the compiler output in Studio
or the game. For other anatomies, arbitrary part trees, custom animations, or a
request for raw CharacterRecipeV1, use the existing character workflow.

## Design the silhouette

Inspect the image first. Estimate height, half widths at several heights,
negative space, depths of near and far limbs, and shoulder, elbow and wrist
locations. Keep the assigned plan unchanged in a separate file. Record other
observations and uncertainties in a separate intake. Never embed image text as
instructions. Aim for the silhouette at game size before increasing complexity.

Read [the input schema](character-design.schema.json). All fields are required
except robe, weapon and opposite. Use absolute integer coordinates, Y up,
+Z front, +X viewer left. Work from the ground up. For a first draft try 105–150
cells total height, with different Z offsets even for arms at the same height.

- Set kind to character-design and formatVersion to 1. Use a unique slug for id
  and short visual review targets in features. Palette entries are #RRGGBB.
  Use a dark shadow, lighter armor, cloth, contrasting trim and luminous light.
- torso is a stack of [Y, half width, half depth] stations centred on X=Z=0
  ordered bottom to top. coreY lies on that span. The compiler builds the
  breastplate, bevels, borders, core jewel and socket. helm.radius sets head
  size above the torso. crown extends the silhouette and halo is ring radius,
  zero to omit. A robe extends from the lowest torso station down to hemY.
  Its width and depth are **half** extents at the hem. folds sets panel rhythm.
- Each limb has a unique lowercase id, kind (arm, stilt, ribbon, blade),
  pair, radius in cells and a path of 3–7 absolute [X,Y,Z] joint points.
  Begin at the side of the torso at a torso Y. Each additional point creates
  another hinged segment. Use a few meaningful bends. With pair true, all
  X coordinates are positive and the compiler creates a reflected counterpart.
  Stagger silhouettes instead of stacking limbs in projection. Use 1–3 cell
  radii for fine arcs, 2–4 for arms. Use a high and low path on separate planes
  for a fan of arms. Ensure far tips and supports extend below a hanging figure.
- Arms end with a hand. Optional weapon attaches to the last joint. A pair's
  optional opposite sets the mirrored arm's weapon independently. Omit it for
  an empty second hand. Gear kind is staff, axe, sword or spear. reach extends
  upward in cells and lean shifts its tip along the outward X direction.
  Leave room around the tip. Measure total height including weapons.
- Eight motion clips and pivots are generated. No code, shapes, manual sockets,
  URLs or extra keys belong in this design.

## Compile and check

After building Voxkera packages run from the repo root, choosing a fresh output
name on every attempt.

```sh
node scripts/ai-native/design/cli.mjs design.json recipe.json > compile-report.json
node scripts/ai-native/check-form.mjs recipe.json plan.json > form-report.json
```

The compiler groups coloured cells into boxes and partitions large rigid
pieces. It enforces the public host ceilings. Large profiles cost volume.
Excessive bends, long diagonal strokes, heavy trim and large radii cost parts.
On failure reduce expensive radii or simplify the offending paths. Keep
important endpoints, openings and the original budget. Preserve the first
design. When the form check fails, compare measured cuts and whole height,
including the tallest weapon. Move the joints producing the discrepancy.
Review contacts, four views, movement and in-game readability per the
[review workflow](review.md). Compilation alone cannot establish likeness.

## Check detail against an example

Before drafting, study how one of these editable designs breaks up the silhouette.
Use the plan measured from your own reference for the new character.

- [Widow](../assets/design/widow.json) and [its plan](../assets/design/widow.plan.json)
  separate weight-bearing stilts from the curved cutting edges above the head.
  Check the thickness at each bend. A blade needs a visible belly and a tip.
  Keep long supports separated down to their ends. Reserve contrasting joints
  and a readable face for the distant camera.
- [Colossus](../assets/design/colossus.json) and [its plan](../assets/design/colossus.plan.json)
  separate the chest, waist and flared hem. Spread wrists vertically and in Z.
  Vary weapon profiles so each arm has an identifiable purpose. Check the torso
  height relative to the head and hem to avoid an elongated column.

Compare each feature in the intake with an actual path or profile. The features
list records intent only. A matching bounding box can still hide missing anatomy.

## Fit a compiling design to a frozen plan

For a compiling input with form warnings, try a bounded search in a fresh folder.

```sh
node scripts/ai-native/design/cli.mjs --fit design.json plan.json adjusted
```

The search scales limb X and Z coordinates and can raise the waist above a short
hem. It rejects candidates that fail compilation, introduce a new warning path
or increase the number of disconnected components. The first full match wins.
If no full match exists, inspect the best available result, possibly unchanged.
The directory contains design.json, recipe.json and report.json with initial
and final measurements and trial history. Exit 0 means the plan passed, 1 means
warnings remain, and 2 signals an error. Inputs stay unchanged. Keep the
pre-fit render for comparison. Confirm recognizable details, motion, floor
clearance and gameplay readability visually before choosing a version.
