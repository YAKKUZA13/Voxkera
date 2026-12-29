# Voxkera documentation

Start with the [root README](../README.md#quick-start) to install the published packages or run the character editor.

| Task | Guide |
| --- | --- |
| Choose an API or inspect exported types | [Public API](public-api.md) |
| Place characters, customize materials, blend poses, share prefab geometry or sweep XZ collisions | [Character and geometry APIs (0.2.0)](engineering/character-and-geometry-api.md) |
| Author a character, animation or attachment | [Character contract](character-contract.md) |
| Generate character JSON in an ordinary chat | [Chat authoring](chat-authoring.md) |
| Turn reference images into recipes with the portable Skill | [AI-native authoring E1](ai-native/e1-portable-skill.md) |
| Validate local assets with machine-readable diagnostics | [Asset CLI](ai-native/cli.md) |
| Capture silhouette/albedo, game-size views and every clip's pose matrix | [Multi-pass render review](ai-native/render-review.md) |
| Edit recipes with source history and reimport checks | [Studio](ai-native/studio.md) |
| Save source-bound review notes, references, evidence and correction history | [Review projects](ai-native/review-project.md) |
| Prepare registered A/B/C trials and anonymous human rating forms | [Pilot evaluation infrastructure](ai-native/evaluation-pilot.md) |
| Review scene parameter boundaries and Tower baseline | [Scene audit](ai-native/scene-parameter-audit.md) |
| Inspect deterministic Tower-local scene presets | [Scene presets](ai-native/scene-presets.md) |
| Place scene instances and inspect their generated hierarchy | [Scene manifest and Outliner](ai-native/scene-outliner.md) |
| Check implementation stages, commits and remaining gates | [AI-native development progress](ai-native/development-progress.md) |
| Compare every specification area with actual code and next work | [Full specification coverage audit](ai-native/spec-coverage-audit.md) |
| Plan reference evaluation, corrections, geometry, scenes and in-game checks | [PathOfBydlo implementation plan (RU)](ai-native/reference-to-game-plan.md) |
| Review the AI-native epic, boss trials and runtime measurements | [Epic 3.1](ai-native/epic-3-1-outcomes.md), [design V2](ai-native/character-design-v2-plan.md), [runtime compiler](ai-native/runtime-compiler.md), [sprint audit](ai-native/sprint-audit.md) |
| Review geometry limitations and an isolated sweep prototype | [Geometry analysis](ai-native/geometry-failure-analysis.md), [spike](ai-native/geometry-spike.md), [dialect RFC](ai-native/geometry-dialect-rfc.md) |
| Compare actual eager/lazy/predictive measurements | [Streaming benchmark and graphs](ai-native/streaming-benchmark.md) |
| Validate local content manifests and compiled caching | [Content cache](ai-native/content-cache.md) |
| Own shared renderer resources and cancel unused loads | [Resource ownership](ai-native/resource-ownership.md) |
| Package source with bounded lossless gzip/Brotli delivery | [Source compression](ai-native/source-compression.md) |
| Review asset-pipeline evidence and remaining release gates | [2026-10-27 checkpoint](asset-contract-checkpoint-2026-10-27.md) |
| Render voxel meshes, rigs and lighting stages | [Babylon guide](voxel-babylon-guide.md) |
| Configure TypeScript for pure packages or Babylon adapters | [TypeScript compatibility](typescript-compatibility.md) |
| Reproduce the screenshots | [Showcase and capture provenance](showcase.md) |
| Publish packages or connect Tower / GitHub Pages | [Publishing](publishing.md) |
| Set up the repository's About and npm links | [Repository presentation](repository-presentation.md) |
| Change a package or contribute a fix | [Contributing](../CONTRIBUTING.md) |
| Review release changes | [Changelog](../CHANGELOG.md) |

## Package guides

[![voxel-babylon depends on voxel-core and engine-recipe. voxel-core also depends on engine-recipe. scene-babylon uses engine-scene. engine-terrain is independent.](media/package-dependencies.svg)](media/package-dependencies.svg)

- [engine-recipe](../packages/engine-recipe/README.md): recipe and character validation.
- [engine-terrain](../packages/engine-terrain/README.md): grid transforms, heights and navigation.
- [engine-scene](../packages/engine-scene/README.md): scene contracts and deterministic composition.
- [voxel-core](../packages/voxel-core/README.md): geometry, VOX I/O and character animation.
- [voxel-babylon](../packages/voxel-babylon/README.md): Babylon voxel and character rendering.
- [scene-babylon](../packages/scene-babylon/README.md): Babylon scene kits and effects.
