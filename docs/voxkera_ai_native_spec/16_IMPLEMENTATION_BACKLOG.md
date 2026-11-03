# Implementation backlog: эпики, зависимости, результаты

**Правило приоритета:** один проверяемый end-to-end vertical slice лучше 10 новых алгоритмов без потребителя. Не объединять все эпики в один PR.

## Epic E0 — Baseline & API inventory (must start)

- **E0-01** Запустить repo на locked Node/npm, `npm ci`, `npm run ci`; зафиксировать commit/результаты/OS/renderer. DoD: markdown audit + CI logs.
- **E0-02** Сопоставить existing Character v1 и Building v3, реальные экспортированные схемы, типы и константы. DoD: compatibility matrix and full sample audit.
- **E0-03** Character test fixture `warden` render/screenshot baseline. DoD: PNG + source hash + test route.
- **E0-04** Просмотреть existing `tower-assets/SKILL.md`; отметить переносимые инварианты и Tower-only policy. DoD: diff design notes.

## Epic E1 — Portable Skill (P0)

- **E1-01** Положить new `skills/voxkera-assets/SKILL.md` в repo; YAML spec compliant, short router; references licensed/relative. DoD: skills-ref validator and text smoke.
- **E1-02** Character-v1 reference guide auto-verified/synced with `characterRecipeJsonSchema`. DoD: CI compares schema samples to runtime.
- **E1-03** Чатовые примеры: creature, humanoid, unsupported case; no agent tool claims. DoD: actual imported results and failure notes.
- **E1-04** Sidecar `*.intake.json`, `*.review.json` proposal used outside strict recipe. DoD: existing loader unchanged, 3 real reports.

## Epic E2 — CLI + tooling (P1)

- **E2-01** Native validation CLI from public exports. DoD: stdout machine JSON, exit semantics, 10 invalid fixtures.
- **E2-02** `schema export`, `inspect`. DoD: matches Zod export and sample topology; no duplicated validation.
- **E2-03** Browser render command with fixed views and manifest; Playwright smoke. DoD: 4 real PNGs, deterministic capture.
- **E2-04** Optional `skill doctor`, compatibility metadata. DoD: detect schema/current installed version; no home dir mutations.

## Epic E3 — Editor (P2)

- **E3-01** Source-backed immutable recipe store + command undo/redo. DoD: tests for 100 random edit sequences.
- **E3-02** Part selection, geometry edit for supported primitives, pivot inspector, socket inspector. DoD: model/recipe round-trip.
- **E3-03** Comparison overlay, 4-view camera, issues panel. DoD: screenshot/regression fixture.
- **E3-04** Semantically patchable JSON, changed-part view; conflict handling. DoD: baseHash conflicts rejected.
- **E3-05** Clip timeline, pose stress review. DoD: socket attachments follow over clip.

## Epic E4 — Scene Authoring (P3)

- **E4-01** identify scene parameters vs algorithm invariants in `ritual-lab.ts`/`procedural-sanctum.ts`.
- **E4-02** named parameter presets and existing seeded Building v3 composition; preserve captures.
- **E4-03** Scene Outliner + instances via manifest for real demo.
- **E4-04** Refactor promoted algorithms into engine only if reused outside Tower; keep authored content inside game.

## Epic E5 — New geometry capabilities (conditional)

- **E5-01** Reference image failures classification; find which 2 primitives unlock most examples.
- **E5-02** Prototype `tapered sweep` independent geometry API with deterministic voxelization/budgets; do not patch v1 secretly.
- **E5-03** RFC for `CharacterRecipeVNext` or extension dialect, migration, schema versioning, test gates.
- **E5-04** Voxel editing layer/patches if editor demand and compile cost justified.

## Epic E6 — Packaging / streaming (P4)

- **E6-01** representative eager/lazy/predictive benchmark.
- **E6-02** manifest and content-hash cache.
- **E6-03** cancellation/ref counting/memory budget.
- **E6-04** optional compressed asset binary/GLB export with loss manifest.

## Critical path

`E0 → E1 → E2-01 → E2-03 → E3-01 → E3-02 → E3-03`, only then E4/E5/E6. E2 may run in parallel with E1 after E0 baseline. E6 must not gate P0 release.

## PR sizing rules

Aim for 1 vertical capability and its tests per PR; do not silently change 6 npm packages. Before merging: `npm run ci`, `npm run smoke:browser` when screenshot changes, packed consumer smoke and API diffs. New public APIs require ADR and changelog.
