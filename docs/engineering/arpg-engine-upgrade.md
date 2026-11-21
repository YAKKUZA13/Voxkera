# ARPG engine integration

Objective: implement the complete PathOfBydlo audit proposal in one engineering
slice, validate the real consumer against packed public artifacts, and leave npm
publication for a separately requested release. Preserve Character v1 recipes,
legacy default transforms, Tower gameplay, and the local-only publishing guide.

## Work and ownership

- [x] Character API: named template/instance types; explicit rest bounds, scale,
  origin and grounding; shared and isolated material overrides; public pose
  application and pure masked pose blending.
- [x] Geometry: exact continuous circle/AABB and circle/circle queries, stable
  spatial candidates and overlapping dynamic occupancy. Integrate nearest contact,
  sweep/slide movement and nav removal fixes into the ARPG.
- [x] Static templates: shared geometry/material ownership, deferred disposal and
  content-sensitive per-scene ARPG prefab cache.
- [x] Consumer integration: use public character types, grounding/material APIs,
  independent locomotion/action/hurt pose composition and action-instance-based
  restart; connect contact timing to projectile ordering.
- [x] Delivery: public API snapshot, package guides, deterministic regressions,
  isolated tarball ARPG verification, production-browser gameplay/resource checks,
  and a final evidence report.

## Acceptance

Public additions remain renderer-independent in core/terrain and Babylon-specific
in the adapter. Gameplay decisions remain in PathOfBydlo. Existing defaults and
fixtures remain compatible. Invalid requests fail before mutating live resources.
Materials/geometry survive template closure while instances remain alive, and all
owned resources return to baseline after disposal. Continuous collision chooses
the actual first contact and cannot tunnel through thin barriers. Removing one
nav obstacle preserves overlapping owners. Windup playback does not restart every
frame. The consumer uses packed package roots rather than a sibling-source link.

## Verified results, 2026-11-21

- `npm run ci`: PASS. Six package boundaries, builds/types/API declarations,
  31 runtime smoke suites and isolated ESM/TypeScript/browser-bundle consumers.
  Log: `artifacts/engineering/ci.log`.
- `npm run smoke:browser`: PASS, all eleven existing browser suites, including
  Studio/export and Copper Relay on isolated tarballs. No Studio feature changes
  were needed. Log: `artifacts/engineering/browser.log`.
- `npm run smoke:arpg`: PASS. The actual copied PathOfBydlo project installed
  six integrity-checked engine tarballs, passed preflight/typecheck/boundaries,
  all 118 tests in 16 files, production web build and renderer browser fixture.
  Logs/report: `artifacts/engineering/arpg-consumer/`.
- Geometry regressions include 480 sampled-distance sweep oracle cases, 100
  spatial/brute-force comparisons, long casts, tiny scales, strict segment
  endpoints, exact corners, stable ties and overlapping ownership.
- The production browser fixture rendered 25 actual simulation actors and
  prefabs, drove movement/cast commands and advancing layered poses, checked
  grounding/material isolation and completed three restart/disposal cycles.
  All scene resource counts and engine counts returned to zero; no browser
  errors. The isolated report sets `isolatedDependencies: true` and records
  Chromium/WebGL2/SwiftShader. This is not physical-device performance acceptance
  or a full game UI/UGC playthrough.
- The implementation checkpoint used local 0.1.0 development archives. The
  subsequent release preparation synchronizes all six libraries to 0.2.0;
  published 0.1.0 artifacts remain immutable. The ARPG uses content-named local
  vendor archives until its separate registry-version switch.
- The working ARPG was also switched to these six vendor archives. Its repeated
  `smoke:engine` and `verify` passed (118/118); engine dependencies are no longer
  filesystem links to the Voxkera checkout.

API/ownership examples: [character-and-geometry-api.md](character-and-geometry-api.md).
The engineering checkpoint did not publish or push. The user subsequently
authorized committing and publishing the synchronized 0.2.0 release; results
are recorded separately in release artifacts. Commits omit coauthor attribution.
