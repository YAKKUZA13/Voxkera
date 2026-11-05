# Staged implementation progress

Original objective: reference/image -> portable CharacterRecipeV1 -> validation /
compile -> Babylon review -> source-backed Studio correction -> game integration.
Follow `docs/voxkera_ai_native_spec/16_IMPLEMENTATION_BACKLOG.md` and work orders.
Keep Character v1 / Building v3 compatible, engine/game boundaries intact.
Commit each verified step with the configured repository author and no coauthor trailer.

## Coverage correction after full specification audit (2026-11-04)

The checkpoints below record narrow backlog deliveries, not completion of the
entire product specification. [The full coverage audit](spec-coverage-audit.md)
supersedes any broader interpretation of COMPLETE. Studio is a working minimum
slice; the broader Scene Studio and independent evaluation remain incomplete. Persistent review projects have
since been implemented as described in review-project.md.
Scene editing is Tower ritual-specific. E5 remains research/RFC, and E6 helpers
remain experimental rather than an integrated runtime asset manager. Independent
quality evaluation and several render/security/performance gates remain open.

SPEC-08/20 render passes, game-size views and generalized quarter-pose matrix
are now implemented; see render-review.md. Source-bound review projects/correction
state are implemented in review-project.md. SPEC-22 pilot infrastructure is
prepared in evaluation-pilot.md; actual model trials/human evaluation remain open.
Source animation authoring is implemented in studio.md; structural parts/sockets
are implemented in studio-structure.md; exact split/merge is implemented in
studio-topology.md. Copper Relay supplies the new-asset playable consumer step
(game-consumer.md). Next ready engineering work: broader Scene Studio. See the audit for the
complete ordered queue and evidence.

## Checkpoints

- SPEC-02/05/10 game consumer: IMPLEMENTED Copper Relay, a separate playable app
  using the actual Studio split/export with identical byte hash. Shared template /
  three independent instances, public navigation, explicit pickup/delivery,
  carried prop/socket alignment, restart/teardown and guarded asset loading.
  Artifact-only delivery verification and visual/video evidence: game-consumer.md.
  No Tower gameplay or public engine package changes; no production-consumer or
  physical-device gate is implied by this bounded example.
  Full CI/tarballs and all eleven browser suites passed. The isolated game run
  typechecks/builds the copied app and records actual Studio-to-game video plus
  64/128 backing-buffer captures; source hashes match exactly.
- SPEC-09 split/merge: IMPLEMENTED exact whole-shape split to an inheriting child
  and guarded parent/sibling merge. Point/child ownership, world voxel/material
  placement and animation are preserved in supported cases; incompatible motion
  and occupied overlap fail atomically. Studio exports a head-shell owl for the
  next consumer step. See studio-topology.md; no public schema/API changes.
- SPEC-02/09/10 structural follow-up: IMPLEMENTED parts/points CRUD, atomic
  parent/owner/track reference rewrites, guarded deletion and explicitly counted
  cascade, rename selection mappings through undo/redo and posed attachments,
  rest-preserving owner/parent changes, rebased review issue links and x10 file
  round trips. Source v1/v3 and public engine exports remain unchanged. Details,
  deletion semantics and evidence: studio-structure.md. Split/merge is next.
  Full CI/tarballs and all nine browser suites passed, plus the current structural
  browser check using a translated/tilted pose for rename preservation.
- UX follow-up (2026-11-05): contextual fixed workspace in the requested burgundy /
  midnight palette; pinned import/export/history, tool rail and playback; mobile
  drawers, paused rest defaults, explicit equipment placement and reset with
  cancellation of late mounts. The inspector selects the actual root on import.
  See studio-workspace.md for the user's reported test-pose issue and evidence.
  Full CI/tarballs and all eight browser suites passed; the direct layout test
  covers 1280×720, 1600×1000 and 390×844. Public schemas/engine exports unchanged.
- SPEC-02/09/10 follow-up: IMPLEMENTED local source animation editor — clips,
  tracks, keys and notification events CRUD; duration/loop/retarget/interpolation;
  chronological retiming, immutable atomic history, guarded agent patches and
  canonical export/reimport. Browser evidence includes actual poses/attachments,
  authored playback markers, event-free seek and ten round trips. See studio.md.
  Full CI/tarballs and all seven browser suites passed on the final implementation.
  Public v1/v3/API/package versions unchanged; no new human fidelity approval.
- SPEC-22 follow-up: PREPARED infrastructure — 12 owned PNG/SVG references,
  rights/hashes/holdout registry, 72 A/B + separate 36 C requests, fixed draft protocol,
  identity/usage/evidence validators and anonymous offline human-rating page.
  Registration remains draft: exact model and independent human feature inventory
  are not supplied. Actual generations/ratings: zero; no quality/effort gain claimed.
  Full CI/tarballs and all browser suites passed. See evaluation-pilot.md.
  Full 40-reference study/analysis remains outstanding.
- SPEC-03/05/09/14/20 follow-up: IMPLEMENTED local review project — closed sidecar,
  validated source/intake/features/issues/evidence, original raster opt-in,
  source/context-bound manual decisions, imported-claim warning, stale approval
  after edit/undo, full journal and eight current-hash agent attempts including
  rejected/no-op edits. Full CI/tarballs/browser and current evidence smoke passed.
  See review-project.md; actual human evaluation remains separate.
- SPEC-08/20 follow-up after full audit: IMPLEMENTED — separate bounded review
  command, neutral/silhouette/albedo, actual 64/128 WebGL buffers, every clip's
  quarter-pose matrix, socket dummies, finite transforms and exact rest reset.
  CI, isolated tarballs, all browser suites and final review smoke passed;
  unchanged knight produced 27 captures. See render-review.md and its proof.
  Persistent review project/correction state followed in review-project.md.
- Foundation: ordinary-chat authoring workflow committed (`a156323`).
- Specification pack committed (`c2c8cb8`).
- E0 audit/baseline committed (`b15c126`); inventory and evidence in implementation-state.md.
- E1 portable skill committed (`200c164`); four samples, independent author trials, genuine
  renders and requested shoulder correction. Visual approval remains separate.
- E2-01 / WO-02: COMPLETE — repository validate command, bounded local input,
  deterministic JSON diagnostics/exit codes, 13 invalid vectors and isolated
  packed consumer; npm ci and full CI passed (artifacts/ai-native/e2-01/).
- E2-02: COMPLETE — schema export and semantic inspection using public engine
  roots; topology, occupied bounds, source hash/version; full CI and isolated
  consumer passed (artifacts/ai-native/e2-02/).
- E2-03 / WO-03: COMPLETE — render arbitrary validated local recipe,
  opt-in neutral profile, exact source-revision readiness and real PNG/manifests;
  deterministic/no-overwrite/missing-browser and translated-pose regressions pass
  with full CI/browser checks (artifacts/ai-native/e2-03/).
- E2-04: optional doctor deferred; existing schema-parity/skill tests cover the
  current local kit. No external installer or npm CLI distribution is required.
- E3-01: COMPLETE — immutable source transactions and SHA-256 history;
  100 randomized edit/undo/redo/reimport sequences, atomic/conflict guards and
  full CI passed (artifacts/ai-native/e3-01/).
- E3-02 / WO-04: COMPLETE — source inspector, history controls, geometry /
  pivot / palette / socket edits, hash-guarded agent edits, validated export /
  reimport and moving attachments. Full CI, tarball consumers and all three
  browser suites passed (artifacts/ai-native/e3-ui/).
- E3-03: COMPLETE — aspect-safe local reference overlay, opacity/alignment,
  four camera views, clickable issue pointers and reviewed knight example.
  Full CI, tarball consumers and all browser suites passed; local evidence in
  artifacts/ai-native/e3-ui/review-{ci,browser}.log.
- E3-04: COMPLETE — stable-ID source changes with before/after navigation,
  explicit baseline, current-hash agent edits and conflict rejection.
  Full CI, tarball consumers and all browser suites passed; local evidence in
  artifacts/ai-native/e3-ui/comparison-{ci,browser}.log.
- E3-05: COMPLETE — clip/time retained through source/socket edits; all-key
  pose review, attachment alignment and event-free timeline seeking.
  Full CI/tarball consumers and all browser suites passed; additional all-key /
  quarter-pose regression passed (artifacts/ai-native/e3-ui/pose-*.log).
  Committed production screenshots in docs/media/ai-native/studio-*.png.
- E4-01: COMPLETE — read-only Tower source inventory, deterministic validated
  scene and 3 real baseline captures; parameters/invariants/render defaults
  classified in scene-parameter-audit.md. Existing SceneKitSpec and density UI
  mismatch documented. No Tower source/gameplay changes.
- E4-02: COMPLETE — Tower commit `4255379`, local named compositions/render
  preset, validated ruin-ring art controls, density UI fix; reference scene hash,
  metrics and all 3 PNG hashes identical. Tower build/typecheck/assets and RTS
  runtime/browser checks passed. See scene-presets.md.
- E4-03: COMPLETE — Tower commit `d1241b8`, local asset/instance manifest,
  Outliner hierarchy + picking, source-backed placement/reassignment/copy/remove,
  undo/redo and bounded import/export. Full CI, tarball consumers and Voxkera /
  Tower browsers, assets and nine RTS scripts passed. Default scene hash,
  metrics and all three PNG hashes unchanged. See scene-outliner.md.
- E4-04: REVIEWED / extraction not triggered — one production ritual consumer;
  no engine promotion without a second actual consumer. See engine-promotion-review.md.
- E5-01: PARTIAL against full SPEC-21 — recorded E1 limitations classified separately from
  lighting/material/deformation/authoring issues; two ranked candidate families
  and ten owned analytic reference probes. Full CI/packed consumers passed
  (artifacts/ai-native/e5-01/ci.log); geometry-failure-analysis.md records limits.
  Ten analytic probes do not satisfy ten independently failing image references.
- E5-02: COMPLETE as isolated spike — branch research/e5-geometry, commit c7268f8,
  worktree D:/projeckt/Voxkera-e5-spike. Bounded deterministic sweep, five measured
  v1 comparisons, 400 oracle trials, ten real Babylon captures and full CI/pack
  passed. See geometry-spike.md. No production schema merge.
- E5-03: RFC complete — opt-in authoring dialect direction, explicit version /
  capabilities, work semantics, migration/loss report and release gates.
  Private executable v1 lowering validated; see geometry-dialect-rfc.md.
- E5-04: REVIEWED / patch layer not triggered — no observed brush task; current
  corpus compile-cost measurements and reopening criteria in voxel-patch-decision.md.
- E6-01: LOCAL SPIKE COMPLETE / full SPEC-13 acceptance PARTIAL — 360 actual browser trials / 36 configurations with ten
  repeats; 50/500/5000 shared and unique controls, warm cache and route/latency
  stress. Full CI/packed consumers passed. Data/plots and scoped go/no-go in
  streaming-benchmark.md; physical-device/upload-only GPU gates remain open.
- E6-02: COMPLETE local tooling — normalized content manifest, strict local
  paths/dependency DAG/host budgets, compiler-identity guard, hash verification,
  immutable compiled CPU cache, LRU/in-flight limits. Full CI/pack + targeted
  tests passed; see content-cache.md. No game scheduler integration.
- E6-03: COMPLETE local tooling — shared resource leases, isolated cancellation,
  late-result cleanup, bounded physical work, pinned LRU and backend-instance
  ownership. Full CI/pack and real NullEngine resource teardown passed; see
  resource-ownership.md. No production scheduler or device-performance claim.
- E6-04: COMPLETE optional lossless delivery prototype — gzip/Brotli content
  chunks and versioned loss/provenance sidecar, bounded verified decompression,
  exact four-recipe round trips. Full CI/pack passed; see source-compression.md.
  GLB conversion remains deferred with explicit semantic-loss gates.
- E5/E6: conditional research/RFC/benchmarks; no silent shape dialect changes,
  runtime scheduler or format migration without measured evidence and decisions.

## Current scope and verification

E2 CLI and E3 source-backed Studio implement the minimum Character v1 path;
broader requirements remain in spec-coverage-audit.md. E4-01/02/03 preserve the actual existing SceneKitSpec consumer rather than
inventing a replacement Building/scene dialect. No new engine exports or runtime
dependency. Package versions remain 0.1.0; these local authoring changes are not
an npm release. Existing public validators remain authoritative.

| Stage | Implementation commit |
| --- | --- |
| E2-01 validate | `64072a1` |
| E2-02 schema/inspect | `e173367` |
| E2-03 render | `4cc1eb4` |
| E3-01 source store | `ec62d3f` |
| E3-02 inspector / round-trip | `3e20fae` |
| E3-03 reference / issues | `044dc44` |
| E3-04 source comparison | `b04f671` |
| E3-05 timeline proof | `eb8639f` |
| E4-01 audit / baseline | `a42868b` |
| E4-02 presets (Tower repository) | `4255379` |
| E4-03 manifest / Outliner (Tower repository) | `d1241b8` |
| E4-04 engine promotion decision | `4bce059` |
| E5-01 failure analysis / owned probes | `e8e1946` |
| E5-02 isolated spike review | `8ed5c10` (prototype branch `c7268f8`) |
| E5-03 dialect / migration RFC | `4eb3859` (private lowering `edddb53`) |
| E5-04 voxel patch decision / cost measurements | `bf817da` |
| E6-01 360-trial streaming experiment | `61da0e5` |
| E6-02 manifest / compiled cache | `57c43ca` |
| E6-03 resource ownership / cancellation | `1cef786` |
| E6-04 verified compressed source delivery | `e1e1d8e` |
| Benchmark environment resume guard | `5b6b559` |

Each implementation step has targeted verification and local logs. Voxkera full
CI includes isolated tarball consumers; UI steps also run all browser suites.
Tower E4 checks include build/typecheck, assets, nine RTS scripts and RTS/assets
browser tests. See per-stage docs for precise paths, provenance and limits.

Pre-existing `docs/publishing.md` changes are outside these implementation commits.
Tower's pre-existing `docs/sciens/asset-contract-roadmap.md` and
`packages/voxel-lab/src/main.ts` edits are also preserved outside commits.
No publishing, pushing, or source image redistribution is implied by local commits.

## Final verification of E4-04 through E6-04 (2026-11-04)

Voxkera full CI, isolated tarball consumers and all three browser suites passed
after the E6 implementations and resume guard. Browser checks include the
character runtime, real four-view rendering and Studio edit/history/reimport,
attachments, reference review and responsive layout. Tower's artifact-only
boundary/typecheck, asset tests, all nine RTS scripts and RTS browser interaction
also passed. Logs are under `artifacts/ai-native/stages-final/` (`ci.log`,
`browser.log`, `tower-typecheck.log`, `tower-assets.log`, `tower-rts.log`,
`tower-rts-browser.log`). No Tower source was changed by these E5/E6 steps.

The geometry worktree is clean on `research/e5-geometry`; its primitive and
loss-aware lowering were not merged into main. All staged commits omit coauthor
trailers. [Remaining conditions](remaining-stages.md#outcome-and-remaining-gates)
distinguish completed local steps from the independent evaluation, public
geometry migration, production scheduler and real-device release gates.
