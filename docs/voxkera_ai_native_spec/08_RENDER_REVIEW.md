# Render review, камера, quality gates и evidence

## Цель

Получить воспроизводимые визуальные свидетельства: одинаковая модель в одинаковой сцене даёт одинаковые ракурсы; агент может локально исправлять дефекты. Валидация формата, геометрии и визуальной идентичности — три независимых результата.

## Review camera manifest (предлагаемый формат sidecar)

```json
{
  "reviewVersion": 1,
  "assetId": "forest-guardian",
  "recipeSha256": "<actual-sha256-generated-by-cli>",
  "views": [
    { "name": "front", "azimuthDegrees": 0, "elevationDegrees": 0 },
    { "name": "side", "azimuthDegrees": 90, "elevationDegrees": 0 },
    { "name": "back", "azimuthDegrees": 180, "elevationDegrees": 0 },
    { "name": "three-quarter", "azimuthDegrees": 45, "elevationDegrees": 15 }
  ],
  "targetResolution": [512, 512],
  "visualStatus": "notEvaluated"
}
```

**Примечание:** конкретное соответствие азимутов `front` выбранному Babylon camera alpha надо проверять тестами относительно +Z forward; не переносить слепо числа из примера. Углы в sidecar — degrees, в runtime Babylon могут быть radians. Координаты/камера задаются относительно model bounds, не фиксированного `radius:14`.

## Renders

1. Front orthographic, side orthographic, back orthographic; 3/4 для объёма; targeted game camera для читаемости в RTS/RPG.
2. Model-normalized center + bounding sphere; framing `max(1.2*objectBounds)`, одинаковый pixel coverage в разных ассетах; прозрачный или нейтральный background.
3. Neutral PBR illumination separately from art lighting; render unlit/albedo pass for material identity; не улучшать несоответствие референсу красивым lighting.
4. Fixed renderer, DPR, antialiasing, exposure, environment, tone mapping, shadow map, pixel height; versioned profile.
5. Independent silhouette pass (dark solid fill) для границ; optional normal/depth/debug colored parts.
6. Screenshot capture via browser from actual Babylon route, not mocked canvas. Use page-ready promise/hook and stable scene frame before capture.

## Hard gates

- Schema, references, limits, compile, no NaN, no missing part references.
- Geometry is non-empty; no accidental detached root; no missing socket transform.
- No unsupported shapes/unknown fields.
- No catastrophic clipping in required view.
- Rig integrity: hierarchy no cycles, joint transforms finite.
- Event track timing monotonic; instance dispose returns resources to baseline where owned.

## Soft gates (review-only)

- Silhouette proportions and readability;
- identity inventory: «big head», «single horn», «red shoulder pad» etc;
- face/front orientation, relative bilateral symmetry/asymmetry;
- dominant color region and adjacency;
- excessive negative space, unnatural gaps, exposed joints;
- clipping/overlap during walk, attack, turn;
- game-size readability at 64–128 px.

Не считать raw silhouette IoU всей гарантией: модель без лица может иметь идеальный внешний контур. Не сравнивать side/back с невидимым референсом как точную истину.

## Scoring rubric (experiment, not engine truth)

Оценки 0–4: silhouette, semantic part structure, defining features, palette/material identity, pose integrity, game-scale readability. Каждая особенность evidence-backed: кадр + observation. 0 — отсутствует, 1 — существенное расхождение, 2 — узнаваемо частично, 3 — хорошо, 4 — близко к референсу/целевому стилю. Итог не заменяет per-feature hard fail. Можно попросить 2 blind reviewers и рассчитывать agreement, не навешивать «объективный percent».

## Screenshot diff vs visual judgment

Playwright `toHaveScreenshot`/pixel diff полезен для regression относительно known-good screenshot; он не умеет ответить «похож ли фантазийный персонаж на референс». Image-based AI scoring — subjective, хранить описания и uncertain flag. Для CI overlay masks и screenshots deterministic. При падении screenshot-regression исследовать renderer/OS/font/GPU drift, а не просто обновлять snapshots.

## Pose stress matrix

Для каждого клипа: t=0, .25, .5, .75, 1 (end-bound semantics), attach dummy equipment на нужный socket, показать before/after, проверить finite transforms, absence of moving geometry falling apart; остановить/seek/reset clip, подтвердить правильный rest и событие. Screenshot montage. Ручная оценка допустима до auto-tests.

## Review result shape (sidecar)

```json
{
  "reviewVersion": 1,
  "recipeHash": "SHA256_GENERATED",
  "structural": "pass",
  "compiler": "pass",
  "render": "pass",
  "visual": "needsChanges",
  "features": [
    { "name": "large head", "status": "pass", "evidence": "front.png" },
    { "name": "right arm connection", "status": "fail", "evidence": "side.png", "targetPartId": "armR" }
  ],
  "decision": "refineRecipe"
}
```

Это **предложенный формат**, не supported сейчас. Настоящий hash обязателен в production; статус `pass` без actual run запрещён.

## Acceptance of MVP render harness

Должен работать local browser/headless без внешнего AI API, выдавать 4 PNG, JSON manifest и exit code. Проверь screenshot размеры и наличие реального rendered object (не просто фоновая картинка). UI должен объявлять `__voxkeraReady` (или иной согласованный hook) только после компиляции, стабилизации камеры и кадра. Нельзя сравнивать кадры из разных HDR/lighting profiles.
