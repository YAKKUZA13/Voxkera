# Scene Authoring: удобные инструменты и устранение magic numbers

## Уровень решения

Не превращаем `ritual-lab.ts` целиком в generic engine. В коде сцены сейчас есть две категории: **render host/test fixture** (обоснованные camera and lights defaults) и **сценическое художественное содержание** (positions, ruins density, radius, composition). Второе следует перевести в рецепт/генераторы, первое оставить в stage presets или renderer config.

Реальный контекст: `Tower/packages/voxel-lab/src/scenes/ritual-lab.ts` включает camera target, radius, exposure, contrast, light intensities и scene-kit build; `fixtures/procedural-sanctum.ts` содержит формулы радиусов, плотностей, высот, random placement. Никакие «магические числа» не должны удаляться без проверки поведения и screenshot baseline.

## Два вида ассетов сцены

- **Building `RecipeV3`:** что можно сделать уже с `Volume`, `Part`, `Group`, `Mirror`, `Row`, `Scatter` и compiler registry. Сначала использовать эти функции; не внедрять новый scene JSON в P0.
- **Scene composition vNext (proposal):** placement наборов character/building/prop instances, lights/camera/effects, external asset refs by allowlisted local IDs, triggers/activation metadata (НЕ gameplay logic).

## Генераторы — как хранить параметры

Для reusable procedural component `ruin-ring` объявить TypeScript schema с дефолтами, ограничениями, normalized units. Param groups: `layout` (inner/outer radius, entry positions, count), `shape` (height/min,max/thickness), `variance` (seed, jitter), `look` (palette, emissive), `budget` (max objects, voxels), `constraints` (preserveEntrances, clearance). Отказ при нарушении инвариантов, не silent clamp.

```ts
// PROPOSAL, не существующий Voxkera API
interface RuinRingParams {
  innerRadius: number;
  outerRadius: number;
  wallCount: number;
  minWallHeight: number;
  maxWallHeight: number;
  entranceAngles: number[];
  clearance: number;
  seed: number;
}
```

Имена параметров вместо `5.15` или `0.72` в функции, но это не значит, что их численные значения неправильны. Художественный preset `ritual-sanctum` задаёт значения; алгоритм определяет constraints и placement.

## Presets vs authored data

`StagePreset`: target camera class/orbit framing, neutral / warm-dusk lighting, exposure, effects budgets. Preset должно жить вне Tower fixture при повторном использовании в других играх; если используется только Tower, пока оставить локально. `RecipeV3` не следует расширять настройками postprocess, пока не ясно, что schema поддерживает.

## Scene Editor MVP (P3)

Hierarchy/selection/transform gizmos, placement with snapping, prefab references by asset ID, copy/mirror/row/group, palette inspector, deterministic regenerate, multi-selection, zones, validation warnings. Scene JSON хранит links на asset manifest, не инлайнит 50 копий большого character JSON.

## Deterministic scene proof

Given same seed/parameters/compiler version → identical stable IDs and transforms. Stable IDs must not depend on mutable array index (use generator id + slot). Property tests: no blocked entrances, no floating ruins without support, max object budget, no overlapping walls beyond tolerance, no unreachable center.

## Performance considerations

Generate geometry offline/build-time when possible. Runtime regenerate only on explicit seed/param change. Reuse identical mesh templates, group instancing by spatial region for culling, avoid rebuilding full scene on every camera frame.

## Migration ritual-lab acceptance

1. Capture baseline screenshot before refactor at reference/opposite/top.
2. Extract named params with mapping from existing magic numbers.
3. Change generator interface but preserve numeric defaults and seeded output.
4. Compare voxel count, nodes, bounds, screenshots, FPS baseline.
5. If output diverges intentionally, include ADR + image evidence.
6. Do not accidentally move scene from Tower to Voxkera if only game-specific artwork.
