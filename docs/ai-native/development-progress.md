# Staged implementation progress

Original objective: reference/image -> portable CharacterRecipeV1 -> validation /
compile -> Babylon review -> source-backed Studio correction -> game integration.
Follow `docs/voxkera_ai_native_spec/16_IMPLEMENTATION_BACKLOG.md` and work orders.
Keep Character v1 / Building v3 compatible, engine/game boundaries intact.
Commit each verified step with the configured repository author and no coauthor trailer.

## Checkpoints

- Foundation: ordinary-chat authoring workflow committed (`a156323`).
- Specification pack committed (`c2c8cb8`).
- E0 audit/baseline committed (`b15c126`); inventory and evidence in implementation-state.md.
- E1 portable skill committed; four samples, independent author trials, genuine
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
- E4-02/03: NEXT — Tower-local named presets with unchanged default composition,
  then scene instance manifest/outliner; consumer regressions required.
- E5/E6: conditional research/RFC/benchmarks; no silent shape dialect changes,
  runtime scheduler or format migration without measured evidence and decisions.

## Current scope and verification

E2-01 files: scripts/ai-native/cli.mjs (+ input/validation adapter if warranted),
tests/smoke-ai-native-cli.ts, isolated consumer CLI smoke, package script and docs.
No new engine exports or runtime dependency. Existing validators remain authoritative.
Run targeted tests, npm ci / npm run ci and packed consumer before commit;
browser capture steps additionally run browser checks. Record pass/fail and limits.

Pre-existing `docs/publishing.md` changes are outside these implementation commits.
No publishing, pushing, or source image redistribution is implied by local commits.
