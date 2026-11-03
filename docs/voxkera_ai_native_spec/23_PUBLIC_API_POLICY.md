# Public API & compatibility governance

## Policy overview

Voxkera has publicly consumed npm packages; target application Tower and future ARPG should remain clean consumers. Developer experience should improve without forcing full engine adoption. Every release MUST preserve v1 Character and v3 Building examples unless a deliberate major-version migration is announced.

## Compatibility matrix to maintain

| Aspect | Character v1 | Building v3 | New authoring tool |
|---|---|---|---|
| Detect format | `formatVersion:1, kind:'character'` | `format_version:3, units[]` | explicit dialect out-of-band |
| Structural validator | exported Zod `characterRecipeSchema` | current `loadRecipe` is basic check; compiler does more | dispatch to actual source |
| Semantic validation | `validateCharacterRecipe` | `compile` + registry checks | no conflicting reimplementation |
| Compiler result | `compileCharacterAsset` in voxel-core | `compile` gives flat building IR | report compatible status |
| Render path | voxel-babylon asset template | voxel-babylon/scene-babylon composition | adapter per dialect |
| Authoring editor | existing character example | future Scene Studio | common shell, separate inspector |
| Migration | none in P0 | none in P0 | explicit migration per dialect |

## API surface layering

`@voxkera/engine-recipe` exports character/source validators, building recipe compiler; `@voxkera/voxel-core` exports geometry/compiled character functions; adapters consume publicly. Tooling facade can wrap but not re-export all Babylon implementation details. Client code should not import package `src` relative paths from external repo.

## Semver and release notes

New optional method without behavior change → minor (depending on current 0.x policy), bug fixes patch; new dialect / behavior change documented ADR and version gate. Since 0.x semver stability can be relaxed, developer trust still benefits from explicit compatibility docs. `schemaVersion`, `compilerVersion`, `skillCompatibility` are distinct pieces of metadata; do not overload npm package version for JSON schema.

## Release checks

- `npm run ci`, API snapshot review, `smoke:pack`, runtime browser smoke;
- fixture tests for old versions;
- consumer Tower and example build with released tarball/pinned versions;
- public docs update + changelog;
- no engine implementation leaked into game fixture;
- new recipe versions only behind feature gates plus migration plan.

## Toolchain release

Skill version should state minimum compatible recipe dialect; CLI `skill doctor` can compare actual exported schema hash from installed package to bundled expected hash and warn if mismatch. Prefer bundling skill in package `files` only if measured install size and license permit; no overwrite of user machine home settings by default.

## Deprecation

Keep old Tower skill until replacement verified; mark it `legacy/Tower-specific`, document link to new generic Skill, release migration note. Avoid breaking users who already installed `tower-assets`. Provide a checksum or `npx skills-ref validate` check in CI (if tool available).
