# E5-03 / ADR proposal: opt-in geometry authoring and migration

Status: RFC completed, **production integration not approved**. Evidence:
[E5-01 classification](geometry-failure-analysis.md), [E5-02 isolated spike](geometry-spike.md).
The prototype proves bounded geometry and compact descriptions on five controlled
sweeps; it does not establish the full independent reference/agent study.

## Decision direction

Prefer a separately versioned, opt-in **authoring dialect** over modifying
CharacterRecipeV1 in place. Existing `.json` assets keep `formatVersion:1,
kind:'character'`; Building v3 and SceneKitSpec stay independent. A future authoring
dispatcher must require a new explicit dialect/version and capability set.
Never treat a private sweep object as an accepted Character shape.

The precise authoring envelope/schema remains a reviewed follow-up, not a new
implemented public API. Its immutable source owns parts, primitive controls,
pivots, socket links and clips. The compiler emits a new explicitly typed result
or a v1 lowering plus loss report; it must not cast v2 data to today's exported
`CompiledCharacterAsset.recipe: CharacterRecipeV1`. Render adapters may consume
neutral voxel/rig data through a deliberate public contract after API review.

## Geometry and work semantics

The measured sweep contract is piecewise-linear union of varying-radius balls,
with spherical caps and integer voxel-center occupancy. This is not an unspecified
smooth curve. Interpolation, elliptical cross-sections and twist each require
separate named capabilities, bounds and regression cases. Fix a boundary tolerance
and numerical determinism scope. Source coordinates remain model-absolute;
part pivots/sockets and rest-relative YXZ animation semantics remain unchanged.

Shape order is deterministic last-color-wins inside a part. No implicit CSG,
cross-part union, material inference, voxel-grid resolution change or deformation
is introduced. Both conservative candidate AABB and worst-case distance-test
counts are checked before enumeration; occupied cells have a separate cap.
For multiple shapes/parts, work limits sum across the asset. A caller may tighten
host limits, never raise them. Empty/subvoxel paths and output overflow are errors,
not silent radius inflation or truncation.

The second candidate, extruded profile, needs its own prototype: bounded simple
2D polygon, explicit local plane/extrusion direction, depth, winding/boundary rule,
self-intersection rejection and conservative volume/edge-work estimates. Bevels,
holes and path extrusion are additional capabilities. It is not implemented by
the tapered-sweep result and must not be advertised as supported.

## Capability/version policy

- Source dialect version, compiler/package version and skill/schema compatibility
  are separate metadata. Canonical source content hashes also include the
  declared interpolation/grid/capability policy where it changes occupancy.
- Reject unknown dialect versions, capability names and strict object fields
  with structured JSON Pointer diagnostics before allocation.
- Keep generated JSON Schema synchronized with the eventual single authoritative
  validator. Do not maintain competing v1 validators or widen today's v1 schema.
- Experimental authoring remains opt-in; exports, CLI dispatch, Studio inspector,
  packed declarations and release notes must agree before release.

## Migration and explicit fallback

1. v1 -> authoring source: preserve exact existing shapes, order, IDs, pivots,
   sockets, palettes and clips. No automatic fitting or shape reordering.
2. authoring -> v1: either a lossless supported primitive mapping or a bounded
   approximation with a separate report and retained original source. Never hide
   an unsupported shape or emit thousands of single-cell boxes.
3. The isolated executable sweep lowering uses at most 64 ellipsoids per part,
   retains original control positions, and passes the actual public v1 compiler.
   If v1 candidate/meshing/voxel ceilings fail, lowering fails; it does not split
   parts or alter host limits automatically.
4. Report canonical authoring-source hash, exact emitted recipe-byte hash,
   source/target dialects, expansion count, occupancy delta, lost controls and
   required loss acknowledgement. "Voxel exact at this grid" is distinct from
   preserving continuous geometry or editable sweep controls.
5. Conversion preserves existing part/socket/track IDs. A future whole-character
   migrator must verify the same rest/world transforms and motion attachments,
   not just produce structurally valid JSON. No whole-character vNext migrator
   is claimed by the single-part private spike.

The private `lowerSweepToV1` example is source code plus executable tests on the
research branch, commit `edddb53`. It emits a valid current recipe **and** explicit losses; there
is no production CLI/editor export path that silently invokes it.

## Gates before public implementation

| Gate | Current evidence / remaining requirement |
| --- | --- |
| Independent image/AI study | Not completed by the balanced analytic probes; use SPEC-22 protocol |
| Bounded deterministic geometry | Sweep spike tests + oracle comparisons passed; profile still requires implementation |
| Migration | Single-part loss-aware sweep lowering demonstrated privately; whole-source/schema migration remains open |
| Editor source model | New schema-aware controls, history, IDs, import/export and mixed primitive round trips required |
| API/packaged consumers | ADR + reviewed new exports/types + isolated tarballs + clean consumer required |
| Compatibility | Current v1/v3 and Tower regressions must keep passing |
| Runtime performance | Per-part meshing, memory, upload/render and physical device checks still required for release claims |

Outcome: keep research available; proceed with existing authoring/runtime tooling
and E6 measurement. This RFC completes the design step without inventing a
released geometry dialect or silently changing engine version 0.1.0.
