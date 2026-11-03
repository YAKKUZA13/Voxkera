# Исследование и исходное состояние (31 октября 2026)

## 1. Что действительно подтверждено (из публичных исходников)

Voxkera `0.1.0`: npm workspace, Node >=24, npm 11.6.2; шесть `@voxkera` пакетов (`engine-recipe`, `engine-terrain`, `engine-scene`, `voxel-core`, `voxel-babylon`, `scene-babylon`); Babylon 7.54.3 — текущий адаптер. `examples/character` уже позволяет редактировать рецепт/позы/attachments. Инварианты публичного Character v1: X right, Y up, +Z forward; абсолютные модельно-воксельные координаты для geometry/pivots/sockets; YXZ Euler [X,Y,Z] в радианах, относительно rest; clips в секундах; box inclusive bounds; byte/shape/budget guards и явные lifecycle contracts.

### Две несводимые друг к другу линейки рецептов

**CharacterRecipeV1:** `formatVersion:1`, `kind:'character'`, `palette[]`, `parts[]`, `sockets[]`, `clips[]`, `budget`, `quality`. Схема Zod с `z.strictObject`, `z.toJSONSchema(...draft-2020-12)`. Семантический валидатор дополнительно проверяет ссылки, граф, бюджеты, тайминги. P0 обязано использовать её, а не создавать замену.

**Building RecipeV3:** `format_version:3`, `name`, `palette` (string), `seed`, `units[]` (`Volume`, `Part`, `Group`, `Mirror`, `Row`), `scatters[]`; существующий `compile(RecipeV3, registry)` даёт `Recipe` v2 плоский IR. Здесь **v2 — внутренний building IR**, не «универсальный character v2».

### Важные потолки Character v1

По `character-schema.ts`: JSON chars 1,000,000; parts 128; shapes/part 64; sockets 128; clips 32; tracks/clip 128; keys/track 256; keys total 8192; candidateCells и meshingCells 250,000; voxels 100,000; palette <=32 (смотри bounded collections). Хостовые лимиты нельзя увеличивать asset-level бюджетом.

### Что НЕ утверждается

- Не подтверждён полностью готовый `voxkera` CLI, Studio продукт, image-to-3D генератор, scene authoring vNext, экспорт glTF или загрузчик streaming.
- Не осуществлён полный локальный git checkout и `npm run ci` на текущей ветке; проверены публичные страницы и их исходники. Agent preflight обязателен.
- Цифры качества, токенов, ускорения и экономии — ещё не измерены.

## 2. Конкурентный ландшафт

### `img2threejs`

Полезно изучить: `SKILL.md`, `docs/ARCHITECTURE.md`. Поэтапность `intake → spec → blockout → structure → form → material → surface → interaction → optimization`, сохранение identity-defining features, ограниченные corrective loops, deterministic geometry gates, визуальный review по реальному browser screenshot. Конкретную архитектуру, код и большие тексты не копировать автоматически. Отказаться от слишком тяжёлого pipeline для P0: наш выигрыш — **формальный исполняемый JSON recipe**, дешевизна и round-trip Studio.

### `Three.js`, `Babylon.js`

Это renderer/framework layers с богатой экосистемой. Voxkera не должен конкурировать по ширине их API, вместо этого: higher-level domain language для game assets, validation, authoring/preview loop. Первичный runtime на Babylon. Межрендерная независимость чистых пакетов сохраняется.

### `Blockbench`

Сильный специализированный visual model editor, low-poly/voxel/animation. Следовательно, «наш редактор удобнее рисовать кубики» — слабый USP. Ключевая особенность Voxkera Studio: редактирование **того же источника**, который возвращает chat skill; семантика, отличительные признаки, безопасные diffs и game integration.

### glTF / meshoptimizer

Существующий Khronos glTF — рациональный interoperability/export target в будущем, но glTF 2.0 прямо заявляет, что не является authoring format и не определяет streaming format. Сохранять рецепт отдельно; экспорт только по отдельному PR с явным указанием потерь (semantic parts/authoring metadata). `meshoptimizer` — опциональный инструмент для benchmark на production geometry, не зависимость P0.

## 3. Показатели и гипотезы, требующие эксперимента

H1: в фиксированном наборе reference images Chat + Voxkera Skill создаёт больше валидных и game-ready ассетов за ту же стоимость модели, чем Chat + ручной Three.js/Babylon.js код.

H2: round-trip через Studio ускоряет исправление неудачного rig/pivot/part без потери прочих характеристик модели.

H3: выше 2–4 однородных ассетов или в сложных сценах standardized geometry reuse уменьшает код и per-instance расходы. Измерять, не предполагать.

H4: lazy/predictive streaming полезен только если initial fetch/compile/peak memory велики относительно scheduler overhead; измерение на конкретных сценариях.

## 4. Принцип проведения исследования в процессе реализации

Каждый неподтверждённый ответ — отдельный spike с протоколом: вопрос → гипотеза → метод → baseline → результат → решение → последствия. Не использовать непроверенные утверждения маркетинга в API docs.

## 5. Известные расхождения и инженерные риски

1. Имя `RecipeV3` (building) рядом с `CharacterRecipeV1` провоцирует ошибочную попытку унификации shape/units. Нужен facade/registry без изменения старого JSON.
2. Chat без инструментов не может сам проверить, что JSON компилируется или визуально схож: возвращать `notEvaluated` и дать способ проверить в редакторе.
3. Генерация из одного вида не определяет скрытую геометрию; маркировать assumptions/неопределённость в **sidecar authoring report**, не в строгой v1 schema.
4. Чужие web reference images несут лицензионные и privacy ограничения; не добавлять чужие референсы в тестовые fixture без разрешения.
5. Качество визуального сравнения зависит от camera match и освещения: не сравнивать RGB пиксели как единственную метрику.

## 6. Проверенные ссылки

- Repo: https://github.com/YAKKUZA13/Voxkera
- Current skill: https://github.com/YAKKUZA13/Voxkera/blob/main/packages/engine-recipe/skills/tower-assets/SKILL.md
- Character schema: https://github.com/YAKKUZA13/Voxkera/blob/main/packages/engine-recipe/src/character-schema.ts
- Character validation: https://github.com/YAKKUZA13/Voxkera/blob/main/packages/engine-recipe/src/character-validate.ts
- Building types/compiler: https://github.com/YAKKUZA13/Voxkera/blob/main/packages/engine-recipe/src/types.ts ; https://github.com/YAKKUZA13/Voxkera/blob/main/packages/engine-recipe/src/compile.ts
- Example fixture: https://github.com/YAKKUZA13/Voxkera/blob/main/tests/fixtures/warden.json
- External skill format: https://agentskills.io/specification
- img2threejs architecture: https://github.com/img2threejs/img2threejs/blob/main/docs/ARCHITECTURE.md
- Khronos glTF spec: https://registry.khronos.org/glTF/specs/2.0/glTF-2.0.html
