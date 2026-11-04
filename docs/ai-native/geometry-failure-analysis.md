# E5-01: geometry failure classification

Reviewed on 2026-11-04 after the E4 scene demonstration. The actual E1 corpus has
four references/recipes, not a statistically representative benchmark. Existing
source hashes, intakes, agent visual review and human-review status remain the
evidence; new geometry cannot fix unknown depth, lighting, materials or cloth.

| Existing case | Recorded limitation | Geometry candidate | Other causes |
| --- | --- | --- | --- |
| moss-courier | stepped hat/feather and diagonal strap | extruded profile for planar contours | inferred rear/depth, reference asymmetry |
| reef-ray | stepped fin/tail contour, two hinged tail sections | profile for fins, sweep for tail | physical orientation/depth uncertain; rigid-part motion |
| signal-lantern | rigid stepped handle/feet and slanted housing | sweep for handle, profile for sloped panels | opaque glass/transmission, inferred back, emission |
| black-gold-knight | stepped helmet/armor/blade bevels; rigid cloak | profile for planar blade/armor/cloak outline | embroidery, cloth/IK, inferred rear, dark contrast |

There is direct support in the recorded corpus for two candidate families:

1. **Tapered sweep:** curved appendages/handles, variable width with a short
   centerline. Prototype first because E5-02 explicitly requests it and a
   bounded mathematical occupancy test can be checked independently.
2. **Extruded profile:** sloped planar outlines. Three existing cases expose
   planar-contour limitations; compactness may improve even when a row-box
   fallback can already reproduce the same integer occupancy.

This ranks follow-up work, not measured human likeness or "most images solved".
Actual source/detail mistakes and palette/lighting/deformation limitations are
separate classes. The user's +20% shoulder correction is already expressible in
v1 and is not evidence for a new primitive.

## Ten controlled owned references

`tests/ai-native/geometry/probes.json` defines five sweep targets (horn, tail,
branch, handle, hair-lock) and five profile targets (shield, fin, roof, banner,
cape). Some map to recorded E1 gaps; the remaining synthetic cases come from the
SPEC-21 use cases. Ten original analytic SVG reference silhouettes are committed
under `tests/ai-native/geometry/references/` with MIT provenance. They are
deliberately balanced technical probes, not ten independent user reference photos
or new agent generations. Front +Z uses +X on image-left, matching the review
camera. Depth is a controlled assumption, not inferred truth about an image.

Reproduce them with `node scripts/ai-native/geometry-probes.mjs --write`.
`tests/smoke-geometry-probes.ts` verifies deterministic source/reference parity,
bounded definitions and that both proposed shape kinds are rejected by strict
Character v1. Existing public validators and all E1 source/review sidecars remain
unchanged. The E5-02 isolated spike will measure source size, work, actual occupied
cells and compile time against equivalent valid v1 approximations; human visual
approval and editor adjustment time remain unmeasured unless actually evaluated.

## Decision and termination criterion

**Go for an isolated tapered-sweep experiment; no production dialect change.**
Test rods, elbow/S-paths, taper/end caps, crossings, duplicate/zero-length knots,
strong curvature, nonfinite values, deterministic output and pre-allocation work
ceilings. Produce genuine Babylon comparisons. Keep the prototype on a local
research branch outside v1 schema and record its commit/worktree. E5-03 must
resolve versioning/capabilities/migration before public integration. A synthetic
occupancy gain alone does not satisfy the full 20-reference/agent-quality study.
