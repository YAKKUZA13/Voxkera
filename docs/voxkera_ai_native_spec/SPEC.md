# SPEC — Voxkera Reference-to-Game-Asset (master index)

**Status:** 0.1-draft, 31 October 2026. **Execution:** implementation by coding agent after current HEAD audit.

## Executive contract

Build a useful AI-native *asset authoring* workflow, not another full game engine: `image or text reference → AI analysis → supported CharacterRecipeV1 → validation → voxel compiler → Babylon render → visual/rig review → optional Studio corrections → gameplay integration`. No required paid API. Keep all authored data editable. Reuse existing engine packages and Tower/ARPG as consumers.

### Must preserve

- Current Character `formatVersion:1, kind:'character'` strict schema and source positions.
- Current Building `format_version:3` compiler and its v2 internal IR; never conflate format names.
- Runtime `X right, Y up, +Z forward`, inclusive integer voxel centres, absolute pivots and sockets, rest-relative YXZ Euler radians.
- Host resource ceilings and strict semantic validator.
- Current Babylon 7.54.3 consumers until explicit test-supported upgrade.

### Prohibited

Fabricated feature support, hidden cloud spending, per-asset JS generated in the runtime recipe, unsupported primitive types, fake compiler/render/test claims, blanket rewrites, unreviewed copying from img2threejs, magic-number renames without output verification, browser JS call-stack predictive loading.

## Implementation reading order

1. `00_AGENT_START_HERE.md`, `01_RESEARCH_BASELINE.md`, `02_PRODUCT_REQUIREMENTS.md`.
2. `03_ARCHITECTURE_ADRS.md` and `04_RECIPE_CONTRACTS.md`.
3. `05_REFERENCE_TO_ASSET_PIPELINE.md`, `06_SKILL_ENGINEERING.md`, `skills/voxkera-assets/SKILL.md` plus references.
4. `07_COMPILER_VALIDATION.md`, `08_RENDER_REVIEW.md`, `20_EXECUTABLE_HARNESS.md`.
5. `09_STUDIO_EDITOR.md`, `10_RIG_ANIMATION.md`, `11_ASSET_API_CLI.md`.
6. `12_SCENE_AUTHORING.md`, `13_RUNTIME_STREAMING.md`, `21_SCHEMA_AND_GEOMETRY_RFC.md` for later work.
7. `14_SECURITY_PROVENANCE.md`, `15_TESTING_BENCHMARKS.md`, `22_DATASET_AND_EVAL_PROTOCOL.md`, `23_PUBLIC_API_POLICY.md` for cross-cutting gates.
8. `16_IMPLEMENTATION_BACKLOG.md`, `17_AGENT_WORK_ORDERS.md`, `18_OPEN_QUESTIONS.md` for execution and open decisions.

## High-level rollout acceptance

**R0 audit**: actual package/API map, reproducible CI log, baseline source hash and screenshots.

**R1 portable generation**: skill valid and compact, >=3 real model attempts, JSON compatible with existing `characterRecipeJsonSchema` and semantic validator, actual compile proof, honest uncertainties.

**R2 executable validation**: robust CLI JSON diagnostics + browser renders of four fixed views and local correction loop.

**R3 Studio**: import/edit parts/pivots/sockets/undo/export/reimport deterministically; motion evidence; no loss of v1 source.

**R4 scenes**: procedural authored configs/presets and reusable generators only when multiple consumers demonstrate value.

**R5 performance**: choose streaming/mesh compression via measured A/B rather than assumption.

## Non-goals for first release

Neural mesh reconstruction, realistic human fidelity, full Unity features, auto-IK, multiplayer, full physics, pure Three.js port, cloud inference infra, unlimited data generation, guaranteed unknown-view accuracy.

## Success definition

The benchmark defined in `22_DATASET_AND_EVAL_PROTOCOL.md` must demonstrate meaningful improvement in *game-ready completion* or total developer effort relative to plain code-gen, at a comparable cost, otherwise refine the DSL/skill instead of expanding the engine broadly.
