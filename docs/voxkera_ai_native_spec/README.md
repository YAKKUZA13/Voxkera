# Voxkera — AI-native Authoring Implementation Pack

**Статус:** проектная документация / запрос на реализацию (31.10.2026). **Версия документации:** 0.1-draft. **Репозиторий:** https://github.com/YAKKUZA13/Voxkera

> Цель: пользователь получает визуальный референс, формирует переносимый Voxkera recipe в обычном мультимодальном чате или агентом, импортирует, проверяет и исправляет в Studio, использует в любой Babylon.js игре. Участие Tower как потребителя, а не источника контрактов.

## ВАЖНО: это НЕ патч в кодовую базу

Документы подготовлены по публичному состоянию репозитория (README, `character-schema.ts`, `character-validate.ts`, `types.ts`, `compile.ts`, существующий `tower-assets/SKILL.md`, тестовый `warden.json`) и внешним спецификациям. Полный локальный checkout в ходе подготовки недоступен: **агент обязан сначала инвентаризировать фактическую ветку**, проверить export/API/тесты и затем адаптировать план. Ни одна предложенная новая команда/пакет/схема не считается реализованной. Пример `examples/character-v1-starter.json` — предварительная заготовка, которую агент обязан прогнать через реальный валидатор.

## Приоритеты

1. **P0:** portable skill → валидный существующий `CharacterRecipeV1` → ручной импорт в существующий Character Example → документированный результат.
2. **P1:** CLI-валидация, renders/review, ошибки с JSON Pointer, канонический sample/fixtures, reproducible screenshot harness.
3. **P2:** локальный Studio workflow (редактирование parts/pivots/sockets, undo/redo, round-trip), character/prop asset profiles без breaking changes.
4. **P3:** декларативное создание сцен поверх Building `RecipeV3`, пресеты, разделение Tower fixtures и платформенных алгоритмов.
5. **P4:** streaming/packing и новые геометрические примитивы только при подтверждённой проблеме по benchmark.

## Навигация

| Файл | Что в нём | Кому читать |
|---|---|---|
| `00_AGENT_START_HERE.md` | готовый запуск работы и запреты | любому кодинг-агенту первым |
| `01_RESEARCH_BASELINE.md` | что подтверждено, конкуренты, ссылки и неопределённости | архитектору |
| `02_PRODUCT_REQUIREMENTS.md` | JTBD, personas, MVP, ограничения, метрики | product/architect |
| `03_ARCHITECTURE_ADRS.md` | модули, потоки, решения ADR, ограничения | architect |
| `04_RECIPE_CONTRACTS.md` | v1/v3, будущий envelope, миграции и IR | compiler engineer |
| `05_REFERENCE_TO_ASSET_PIPELINE.md` | этапы анализа→генерации→проверки | AI engineering |
| `06_SKILL_ENGINEERING.md` | стандарт Agent Skills, portable/executable, тестирование SKILL | AI engineering |
| `07_COMPILER_VALIDATION.md` | строгий парсер, graph/budgets, диагностические ошибки | compiler engineer |
| `08_RENDER_REVIEW.md` | рендер, камера, golden screenshots, quality gates | QA/rendering |
| `09_STUDIO_EDITOR.md` | UI, команды, история, JSON round-trip | frontend |
| `10_RIG_ANIMATION.md` | семантические части, повороты, сокеты, pose stress | animation engineer |
| `11_ASSET_API_CLI.md` | CLI и API, конвенции stdout/exit, семантика | tooling |
| `12_SCENE_AUTHORING.md` | сцены, генераторы, магические числа ritual-lab | scene engineer |
| `13_RUNTIME_STREAMING.md` | manifests, загрузка, профилирование, кэш | perf engineer |
| `14_SECURITY_PROVENANCE.md` | untrusted JSON/skills, права, авторство | security |
| `15_TESTING_BENCHMARKS.md` | unit, integration, e2e, visual, A/B | QA |
| `16_IMPLEMENTATION_BACKLOG.md` | этапы и трассируемые задачи | исполнитель |
| `17_AGENT_WORK_ORDERS.md` | независимые задания для Codex, с DoD | агент |
| `18_OPEN_QUESTIONS.md` | решения, которые нельзя выдумывать | tech lead |
| `19_SOURCES.md` | официальные ссылки, назначение, проверки | исследователь |
| `20_EXECUTABLE_HARNESS.md` | Playwright/Babylon proof pipeline и статусы | tooling/rendering |
| `21_SCHEMA_AND_GEOMETRY_RFC.md` | новые геометрические примитивы: математика и бюджеты | core engineer |
| `22_DATASET_AND_EVAL_PROTOCOL.md` | полноценный эксперимент Voxkera vs обычный AI code-gen | R&D |
| `23_PUBLIC_API_POLICY.md` | публичные API, semver и поддержка старых рецептов | maintainers |
| `SPEC.md` | краткий интегральный master-contract | агент |
| `AGENTS.md` | инструкции для coding agents | агент |
| `skills/voxkera-assets/SKILL.md` | **готовая предлагаемая portable skill инструкция** | AI чат или coding agent |
| `skills/voxkera-assets/references/*.md` | справочники для skill | AI agent по запросу |
| `examples/*` | JSON и инструкции проверки | QA/agent |

## Как запускать

1. Скопировать **все файлы** в `docs/ai-native/` рабочей ветки (не заменяя существующие модули автоматически).
2. Передать агенту `00_AGENT_START_HERE.md` и поручить первый PR **только P0-Audit + Skill**.
3. Привязать generated skill к реальным текущим схемам; актуальный `characterRecipeJsonSchema()` — источник истины.
4. В каждой PR сохранять обратную совместимость с `tests/fixtures/warden.json` и фактическими фикстурами Building v3.
5. Переход на следующий этап только после тестов и визуального артефакта предыдущего.

## Терминология

- **Recipe:** редактируемый структурированный исходник ассета.
- **IR:** промежуточный результат компилятора (не публичный editable source).
- **Asset profile:** характер поведения объекта (static prop, articulated prop, character, building); не произвольный новый `kind` в v1.
- **Quality gate:** проверяемое условие; структурная валидность **не равна** сходству с референсом.
- **Studio:** расширение существующего `examples/character`, а не немедленно новый движок.
- **MUST / SHOULD / MAY:** обязательное / желательно / опциональное условие спецификации.

## Границы

**В MVP нет** универсальной photo-to-mesh реконструкции, auto-skinning, IK, полной физики, cloud AI SaaS, WebGPU-port, импорта произвольных внешних URL, исполнения JS из рецепта и наблюдения за browser call stack. Проект должен давать качество в конкретной ограниченной стилистике, а не обещать любую картинку один-в-один.
