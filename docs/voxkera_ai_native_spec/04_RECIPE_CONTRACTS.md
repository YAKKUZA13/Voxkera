# Контракты рецептов: существующее и предлагаемые расширения

## Часть A. Существующий CharacterRecipeV1 (реализовано в 0.1.0)

Источник истины: `packages/engine-recipe/src/character-schema.ts`, `character-validate.ts`, `docs/character-contract.md`, `tests/fixtures/warden.json`.

Top-level поля: `formatVersion: 1`, `kind: 'character'`, `id`, `palette`, `parts`, `sockets`, `clips`, `budget`, `quality`. Глубокую схему не дублировать вручную: экспортировать `characterRecipeJsonSchema()`. Schema STRICT: неизвестные поля — ошибка.

**Геометрия:** `parts[].shapes[].kind = 'box' | 'ellipsoid'`. Box: `min:[int,int,int], max:[int,int,int], color: paletteId`. Ellipsoid: `center:[number,number,number], radii:[positive,positive,positive],color`. `parts[].pivot` и `sockets[].position` абсолютные модельные координаты, а не local-to-parent. Boxes включают обе границы. X→right, Y→up, +Z→forward.

**Rig:** ровно один root, `parent` optional для root, без циклов, parent declaration order arbitrary. Часть с zero shapes — уточнить реальную схему в исходнике; не предполагать, что может существовать. Перемещение частей нельзя заменять на vertex skinning.

**Clips:** id, duration seconds, loop, tracks, keys с `time`, `rotation:[X,Y,Z]` rad YXZ rest-relative, `translation` rest-relative grid units. Проверять порядок keyframes, общую длительность, events и semantics.

**Limits:** не повышать host ceilings. `budget` может только снижать `candidateCells`, `meshingCells`, `voxels` относительно host maxima. Учесть большой work cost для огромных sparse AABB.

**Quality:** `criticalFeatures[]`, `requiredViews[]` — текст для review, а не автоматический тест на сходство. Не писать сюда числовую оценку AI.

## Часть B. Существующий Building RecipeV3

Source `types.ts`: `format_version:3`, `name`, `palette: string`, `seed`, `units: Unit[]`, `scatters?`. `Unit`: tagged `Volume`,`Part`,`Group`,`Mirror`,`Row`. `Volume` имеет footprint [widthX,depthZ], height, walls/roof/openings; `Place` использует Origin/At/OnTopOf/Beside/OnFace. `Scatter` = zone (GroundRing/WallFace) + rule (Clutter/Patch). Compiler возвращает плоский `Recipe` v2 IR. Это **не** `CharacterRecipeV2`.

**Migration policy:** P0 building recipes не трогаем; P3 добавляем адаптер для общего asset manifest/Studio selection, но не переименовываем поля и не расширяем через умозрительные `kind:'scene'`.

## Часть C. Proposed outer manifest v0 (НЕ supported engine input)

Мотивация: хотим описывать тип, совместимость, provenance и dependencies, но не смешивать с v1/v3. Формат сохраняется в отдельном `manifest.json` и не передаётся в `loadCharacterRecipe`.

```json
{
  "manifestVersion": 1,
  "assets": [
    {
      "id": "warden",
      "source": "./warden.json",
      "recipeType": "character-v1",
      "contentHash": "sha256:TO_BE_COMPUTED_BY_TOOL",
      "dependencies": [],
      "reviewSidecar": "./warden.review.json"
    }
  ]
}
```

В production реальный hash хранит 64 hex chars; placeholder выше недопустим в выполненном manifest. Версия envelope независима от версии рецептов. Условия: stable asset ID, safe relative local path, exact hash, no remote URL, optional per-zone priority в P4.

## Часть D. Planned schema evolution (not P0)

Предлагаем **не** `formatVersion:2` немедленно, а RFC для следующих требований:

1. `kind: 'prop'` — только если character v1 не подходит и дизайн обоснован; собственная schema, namespace/schema ID, distinct compiler path.
2. Geometry features: tapered sweep, extruded cross-section, capsules/cylinders, parametric symmetry, reusable component subtree, sparse voxel patches. Каждый примитив: математическое определение, bounding volume, deterministic rasterization, budget, tests, image cases.
3. Reusable hierarchical instances/reference with cycle detection; typed procedural generators.
4. Optional authoring-only metadata в sidecar до явного migration.
5. Semantic state / clip categories (`idle`, `walk`, `interact`) — метки, не gameplay logic.
6. No breaking value mapping silently: миграции должны уметь `old → new → canonical old?` или явно сообщать о потерях.

### Не надо вводить кастомную animation engine

Следует надстраиваться над существующими clips и template/instances. IK, blend-tree, per-joint constraints — отдельные RFC, только если подтверждено потребительским сценарием.

## Часть E. Proposed canonical IR

**Никогда не называй его `RecipeV2`**, это уже занято building compiler. Выбрать, например, `AssetBuildIR` как `internal` в tooling package. Должен хранить: renderer-neutral voxels/meshes + stable part IDs + transform hierarchy/pivots + sockets + clips + material slots + bounding boxes + budget usage + source-map from recipe pointers. Частные детали API сначала согласовать с existing `compileCharacterAsset` и его результатом.

Source maps полезны Studio: по выбранному мешу находить `parts[3].shapes[1]` и делать правки исходника.

## Часть F. Порядок миграций

1. Снять JSON fixtures и golden snapshots.
2. Добавить new format параллельно, не менять старую структуру.
3. Писать explicit `migrateCharacter1ToN` с диагностикой lossiness.
4. Сравнить bounds, voxels, transforms и attachment motion на прежних ассетах.
5. Обеспечить file opening older format на долгий период.
6. Публиковать new major только по semver и потребительским тестам.
