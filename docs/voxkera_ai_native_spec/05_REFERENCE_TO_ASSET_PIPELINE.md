# Reference-to-Asset — исполняемый процесс и состояния

## Принцип

Агент не пишет произвольный Babylon/Three.js factory. Он описывает **наблюдаемую** геометрию и семантику объекта в recipe, используя capabilities установленной версии Voxkera. Неизвестное обозначает assumptions. Кодовые и зрительные проверки разделены.

## State machine

```text
INTAKE → CLASSIFIED → SPECIFIED → BLOCKED_OUT → RECIPE_DRAFTED
                                ↓                    ↓
                             UNSUPPORTED       STRUCTURAL_VALIDATED
                                                     ↓
                                               SEMANTIC_VALIDATED
                                                     ↓
                                                  COMPILED
                                                     ↓
                                             RENDERED (tool mode)
                                                     ↓
                                               VISUAL_REVIEWED
                                           ↙              ↘
                                    NEEDS_REFINEMENT    APPROVED
                                           │
                                           └→ PATCHED → REVALIDATE → ...
```

`UNSUPPORTED`/`NEEDS_INPUT` — допустимые результаты. Нельзя автоматически `APPROVED` при отсутствии screenshots или зрительного review.

## Stage 0. Intake

Вход: картинка (необязательно сохранённая локально в chat mode), пользовательский тип, стиль, intended scale, действия и ограничения; можно принять лишь текстовое описание, но это отдельная ветвь `text-to-asset`, не выдавать за fidelity-from-image.

Выход **sidecar intake**: reference ID/путь/возможный хэш; media type/dimensions при tool access; copyright provenance; тип объекта; предполагаемый viewing angle; visible/inferred attributes.

Проверки: читаемое изображение; не несколько совершенно разных объектов без явного выбора; достаточно информативен силуэт; неизвестные стороны отмечены; риск запрещённых деталей отсутствует.

## Stage 1. Image analysis (наблюдение до синтеза)

Три масштаба: **macro** (силуэт, общая высота/ширина, части и major color areas), **meso** (строение головы, плеч, характерные выступы, joints), **micro** (узоры, пятна, маленькие рожки/пуговицы). Сначала именовать наблюдаемое, потом строить гипотезу 3D. 

Нормализовать в body-units, например общий рост = H, относительные ширина головы=0.35H и т.д.; это не метрический замер из одного изображения, значения approximate. Записать `criticalFeatures` максимум 24, ранжировать по визуальной идентичности. Полезно отдельно `negativeFeatures`: чего быть не должно.

## Stage 2. Feasibility classification

| Тип | P0 путь | Когда отказ |
|---|---|---|
| humanoid stylized | CharacterRecipeV1 | clothing/hair complex geometry mandatory |
| simple creature | CharacterRecipeV1 с собственной иерархией | требуется мягкий deforming body/IK |
| static prop | проверенный Character v1 wrapper *только при необходимости*; RFC prop preferred | нельзя обосновать skeleton в модели, лучше отложить до prop v1 |
| building | Building RecipeV3 позже | нет registry primitive или требуется scene kit не представленный recipe |
| photoreal person | unsupported P0 | требуются face/skin fidelity/texture projection |

Skill не должен выдумывать поддержку `sweep`, `voxelBrush`, `IK`, `textureURL`, `blendTree` в Character v1.

## Stage 3. Semantic decomposition

Определить hierarchy: core/root → torso/head/limbs → ornaments → optional socket owners. В P0 каждый moving region — отдельная часть, неподвижные соседние детали группировать для meshing. Для головы и суставов задавать pivots в absolutes model-grid. Не ставить pivot в визуально красивое, но физически неработающее место. Выбрать +Z как forward при неоднозначной 2D картинке, сохранить предположение в sidecar.

## Stage 4. Blockout

Сначала **не более 6–12 крупных shapes**: силуэт/пропорции/цветовые пятна. Не тратить бюджет на глаза/мелочь, пока блок-аут не читается в обычном масштабе игры. Совместимые box/ellipsoid. В P0 при отсутствии screenshots чат не делает утверждение о сходстве, а советует импортировать и посмотреть.

## Stage 5. Structural details and color

Разделить colors на albedo/material ranges; palette максимум по текущей schema (проверить). Сложные цветовые переходы/прозрачность/текстуры в P0 не симулировать сотнями невидимых вокселей. Не использовать эмиссию для яркости всего персонажа; если surface supports emission — использовать точечно и строго по схеме.

## Stage 6. Rig/animation minimum

Если персонаж, выбрать минимум **idle** или явно осмысленный clip: 2–3 ключа; rest-relative Euler; check returns to rest для loops; clip names намеренно semantic. Не добавлять `walk` просто ради «game-ready», если нет ног/движений; для пропов action может быть `open`/`close` если схема позволяет, иначе без clips.

## Stage 7. Validation

- Chat mode: soft checklist + честно `not run`.
- Executable mode: строгая validator API, compile, bounds budget, test fixture, report. Нельзя `fix` ошибки путем увеличения host ceiling; нужно упрощать shape.

## Stage 8. Capture / visual review

Tools mode: camera-matched front/side/back/three-quarter + target game-resolution screenshot; standardized lights/materials. Separate silhouette score from required feature checklist and rig stress checks. Risk under single-view: back never known, not scored for likeness to original.

## Stage 9. Bounded correction loop

Max recommended 3 iterations per stage, 8 per asset as experiment defaults (конфигурируемые policy, не runtime constants). Каждый шаг: конкретный defect → конкретные part IDs / JSON Pointer → expected visual improvement → JSON patch → recompile → screenshot. Если не улучшилось дважды или capability отсутствует → `stop/needs-input`, а не бесконечная перестройка.

## Stage 10. Delivery

- `asset.json`, `asset.intake.json` (optional), `asset.review.json` (optional), screenshot paths, results summary.
- State `compiled` только по фактическому compiler result, `reviewed` только по фактическому review.
- Проинформировать пользователя, какие стороны модели были выдуманы, какие фичи нереализуемы и как исправить.

## Failure taxonomy

`INVALID_INPUT`, `UNSUPPORTED_STYLE`, `AMBIGUOUS_VIEW`, `SCHEMA_INVALID`, `SEMANTIC_INVALID`, `BUDGET_EXCEEDED`, `EMPTY_GEOMETRY`, `RIG_INVALID`, `RENDER_FAILED`, `LOW_FIDELITY`, `NO_VISUAL_EVIDENCE`, `RETRY_LIMIT`. Не возвращать opaque Error при исправимой проблеме.

## Determinism / artifacts

Save a manifest of compiler version, recipe SHA-256, camera profile, rendering engine versions, quality-gate version; при изменении input сбросить approval. Не сохранять mutable screenshots под тем же именем без content hash в пути.
