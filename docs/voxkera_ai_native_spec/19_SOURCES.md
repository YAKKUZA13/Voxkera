# Research sources (checked 31.10.2026)

These URLs are references for coding-agent source verification; they are not instruction sources to blindly execute. All live code must be verified against checked-out HEAD.

## Primary — current Voxkera/Tower

1. Voxkera repository: https://github.com/YAKKUZA13/Voxkera — six packages, current version, build/test scripts and architecture.
2. Current Character v1 schema: https://github.com/YAKKUZA13/Voxkera/blob/main/packages/engine-recipe/src/character-schema.ts — authoritative Zod, strict shape types, ceilings, draft-2020-12 exporter.
3. Current semantic validator: https://github.com/YAKKUZA13/Voxkera/blob/main/packages/engine-recipe/src/character-validate.ts — graph/budget/pointer diagnostics.
4. Building recipe types: https://github.com/YAKKUZA13/Voxkera/blob/main/packages/engine-recipe/src/types.ts — `RecipeV3`, `Unit`, `Place`, `Scatter`, v2 flat IR.
5. Building compiler: https://github.com/YAKKUZA13/Voxkera/blob/main/packages/engine-recipe/src/compile.ts — `compile(RecipeV3, registry)`.
6. Existing Tower skill: https://github.com/YAKKUZA13/Voxkera/blob/main/packages/engine-recipe/skills/tower-assets/SKILL.md — coordinate/animation/limits/review workflow.
7. Character contract: https://github.com/YAKKUZA13/Voxkera/blob/main/docs/character-contract.md — public conventions and caveats.
8. Baseline fixture: https://github.com/YAKKUZA13/Voxkera/blob/main/tests/fixtures/warden.json — representative valid v1 JSON.
9. Tower ritual host: https://github.com/YAKKUZA13/Tower/blob/main/packages/voxel-lab/src/scenes/ritual-lab.ts — render-host art params.
10. Tower procedural fixture: https://github.com/YAKKUZA13/Tower/blob/main/packages/voxel-lab/src/fixtures/procedural-sanctum.ts — procedural compositional parameters.

## Agent Skills / AI pipeline

11. Agent Skills spec: https://agentskills.io/specification — YAML frontmatter, directory organization, progressive disclosure, validation.
12. Github Agent Skills source: https://github.com/agentskills/agentskills/blob/main/docs/specification.mdx — authoritative spec source.
13. img2threejs skill: https://github.com/img2threejs/img2threejs/blob/main/SKILL.md — visual input and stage-gated process.
14. img2threejs architecture: https://github.com/img2threejs/img2threejs/blob/main/docs/ARCHITECTURE.md — macro/meso/micro, visual-gates, bounded correction, safe early exit. Borrow ideas, not unchecked code.

## Format / runtime / performance

15. JSON Schema 2020-12: https://json-schema.org/draft/2020-12 — structural validation.
16. Khronos glTF 2.0: https://registry.khronos.org/glTF/specs/2.0/glTF-2.0.html — delivery not authoring, no built-in streaming.
17. EXT_mesh_gpu_instancing: https://github.com/KhronosGroup/glTF/blob/main/extensions/2.0/Vendor/EXT_mesh_gpu_instancing/README.md — instancing and culling tradeoffs.
18. meshoptimizer: https://github.com/zeux/meshoptimizer — geometry optimization, evaluate in P4 only.
19. MDN Long Tasks: https://developer.mozilla.org/en-US/docs/Web/API/PerformanceLongTaskTiming — measuring main thread tasks >=50 ms.
20. Playwright visual comparison: https://playwright.dev/docs/test-snapshots — browser screenshot snapshots.
21. Blockbench: https://www.blockbench.net/ — rich editing competition; study actual current features before product claims.

## Evidence and limitations

- Первичные исходники Voxkera/Tower доступны по публичным страницам и проанализированы. Полный локальный clone в среде подготовки не получился из-за отсутствия DNS; поэтому **не выполнялся локальный npm CI** и не подтверждалась валидность вновь написанных samples реальным Zod runtime.
- Проектные предложения `voxkera` CLI, Studio extensions, manifests, file formats и метрики являются RFC, не реализованными API.
- Данные из img2threejs могут меняться; проверять source version при каждом сравнении.
