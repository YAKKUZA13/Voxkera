# PRD — Voxkera Reference-to-Game-Asset

## Vision / positioning

«From reference to editable, animation-ready assets». Не универсальный game engine и не AI SaaS; локально исполняемая, agent-friendly authoring система для low-poly/voxel browser games.

## Jobs-to-be-done

1. **Solo dev:** когда есть художественный референс, хочу создать игровой объект без Blender и без генерации сотен строк engine code, чтобы сосредоточиться на геймплее.
2. **Coder+agent:** когда AI построил неудачную модель, хочу исправить несколько частей, не регенерируя всё целиком.
3. **Content designer:** когда делаю уровень, хочу повторно использовать, параметризовать и разместить ассеты, сохраняя контроль над сценой.
4. **Game developer:** когда реализую движение/атаку/взаимодействие, хочу ссылаться на semantic clips/sockets, не зависеть от конкретной сетки.

## Пользовательские истории и критерии

| ID | User story | Acceptance |
|---|---|---|
| US-01 | Получить JSON из одного изображения в обычном чате | Skill работает без терминала/API, не пишет неизвестные поля, помечает непросмотренную геометрию как допущение в сопроводительном отчёте |
| US-02 | Импортировать Chat JSON в example | Schema+semantic+compile passes либо точные JSON Pointer diagnostics |
| US-03 | Посмотреть модель | repeatable front/side/back/3Q, один и тот же свет и масштаб, камеры не обрезают модель |
| US-04 | Исправить части | изменение pivot/part/socket → preview → export → re-import даёт тот же смысл и валидный JSON |
| US-05 | Использовать в игре | публичный engine API, no bespoke per-asset renderer, instance lifecycle, animation events без damage logic |
| US-06 | Создать неживой объект | поддерживается наиболее дешёвым совместимым профилем; не требуется искусственная походка/риг |
| US-07 | Прервать плохую генерацию | ясная причина: low fidelity, unsupported topology, hidden sides, unsupported primitives |
| US-08 | Применить агентский corrective loop | ограничение количества итераций, действие меняет локальную область, evidence сохраняется |

## P0 Scope

**Включить:** существующий CharacterRecipeV1; стилизованные гуманоиды и простые non-humanoid (без сложной деформации кожи); до 3 тестовых классов: character, simple creature, articulated prop в виде character-v1 только если семантически обосновано; portable skill, review checklist, importer/validation, один пример интеграции.

**Исключить:** генерацию произвольных реалистичных лиц/одежды, arbitrary 3D reconstruction, smooth skinning, morph targets, AI inference на наших серверах, гарантированное визуальное совпадение, нетривиальную архитектурную оптимизацию.

## P1-P2 Scope

Tool-assisted render comparisons; stable CLI; asset inspection; visual editing parts/pivots/sockets/animation tracks; export and undo/redo; свой `prop` контракт только после ADR и без разрушения v1.

## Входные данные

- reference `image` как вложение в чате, файл в агентском workspace или локальный drag-and-drop в Studio;
- тип объекта (character/creature/prop/building), ориентировочная стилистика, целевой размер в игре;
- необязательные expected actions: idle, move, interact, open, attack;
- ограничения по трудоёмкости/детализации и известные отличительные детали.

Инструкция должна иметь разумный default при неполных полях; не угадывать невидимые стороны как наблюдаемый факт.

## Выходные данные

- **Editable recipe:** валидный исходник в поддерживаемой версии;
- **Review notes:** какие признаки сохранены, какие не удалось реализовать, assumptions, confidence и границы;
- **Runtime:** scene-compatible instance через поддерживаемый API (не генерируемое AI произвольное исполнение);
- **Evidence (tool-assisted):** screenshots, compile stats, визуальная review sheet, logs.

## Quality budget / performance

Хостовые лимиты schema из исходников обязательны, artist-level budgets выбираются строго ниже host. Не ставить в PRD фиктивный KPI `95% visual similarity` без исследования. Рекомендуемые initial research goals: structured valid after one agent pass ≥80% на 20 поддерживаемых reference; successful build ≥95% среди schema-valid; редакторное исправление без потери других частей в 100% deterministic regression cases. Это **пороговые цели для эксперимента**, не фактические показатели.

## Nonfunctional

- deterministic seed; одинаковый recipe+версия compiler+parameters ⇒ одинаковый content hash/geometry topology;
- невоспроизводимые screenshots не считаются quality evidence;
- browser main-thread responsiveness; ограничение циклов/размеров;
- пригодность для npm, ESM, TS, CI GitHub;
- offline authoring без обязательного облачного аккаунта;
- graceful error для неподдерживаемых feature requests;
- эксплицитный provenance с хэшами в sidecar, без утечки оригинального изображения.

## Визуальная пригодность и границы обещания

Процедурный low-poly/voxel стиль. При одном референсе заднюю часть агент *оценивает*, а не восстанавливает точно. Если ключевая характеристика — прозрачный сложный материал, длинные гибкие элементы, реалистичная кожа/волосы — агент вправе остановиться с `unsupported` или предложить стилизацию. Не маскировать техническую невозможность риторикой.

## MVP launch demo

Видеодемонстрация: «один референс → Chat prompt → JSON → import → part/pivot fix → animation preview → Tower/ARPG scene». Показывать исходник/результат side-by-side и реальные проверки; никакого fake one-click если этапов больше.
