# Готовые work orders для Codex и других кодинг-агентов

**Как пользоваться:** каждое задание можно выдать отдельным сообщением, вместе с `00_AGENT_START_HERE.md`. Исполнитель обязан прочитать referenced docs и работать в текущем репозитории, а не в пустом sandbox.

## WO-00 — Audit & baseline (первым)

> В репозитории Voxkera прочитай `docs/ai-native/00_AGENT_START_HERE.md`, `01_RESEARCH_BASELINE.md`, `03_ARCHITECTURE_ADRS.md`. Сделай inventory реального HEAD: npm packages/public exports, Character v1 и Building v3, существующий tower-assets SKILL, Character Example, тесты. Выполни npm ci/npm run ci/npm run smoke:browser при наличии окружения. Сохрани `docs/ai-native/implementation-state.md` с commit hash, актуальными API, падающими тестами, discrepancies SPEC vs HEAD. Не изменяй engine architecture, не добавляй будущие API. Верни отчёт с проверяемыми командами и файлами.

**DoD:** baseline commit, runtime, tests report; отклонения documented; без переписывания кода.

## WO-01 — Build portable Voxkera Skill

> Прочитай `06_SKILL_ENGINEERING.md`, `05_REFERENCE_TO_ASSET_PIPELINE.md`, `04_RECIPE_CONTRACTS.md` и `skills/voxkera-assets/SKILL.md`. Интегрируй новый skill в репозиторий, корректируя ВСЕ ссылки/примеры по фактической `characterRecipeJsonSchema`. Не удаляй старый tower-assets skill, не добавляй неподдерживаемые поля/shape types. Подготовь один самодостаточный portable prompt для обычного чата и набор из 3–5 сгенерированных samples, запусти существующий `npm run validate:character -- <file>`, затем compile. Если браузер доступен, capture 4 views и review. Добавь тесты samples. Не выдавай pass без логов.

**DoD:** skill frontmatter passes spec; sample JSON passes; reproducible evidence; chat and tools modes explicitly separated.

## WO-02 — CLI diagnostics

> Прочитай `07_COMPILER_VALIDATION.md`, `11_ASSET_API_CLI.md`, `14_SECURITY_PROVENANCE.md`. Реализуй минимальный CLI subcommand `validate <file> --type character-v1 --json`, используя только root exports `engine-recipe` и `voxel-core`. Никакого дублирования Zod schema. JSON output+correct exit codes, max input size, errors. Добавь test vectors и smoke packed consumer. Не реализуй render/export в этом PR.

**DoD:** 10 негативных тестов, пример `warden` pass, npm ci and CI pass.

## WO-03 — Browser renders

> Прочитай `08_RENDER_REVIEW.md`, `15_TESTING_BENCHMARKS.md`. Используй существующий Babylon Character Example; сделай детерминированную сцену review, readiness hook, 4 named views, actual Playwright screenshots+manifest. Различай structural and visual statuses. Сохрани regression fixtures. Не требуй облачного AI. Don't overwrite snapshots without explaining differences.

**DoD:** 4 PNG (nonblank), manifest actual hash/renderer, npm smoke, stable same asset views.

## WO-04 — Studio round-trip

> Прочитай `09_STUDIO_EDITOR.md`, `10_RIG_ANIMATION.md`. Расширь существующий Character Example: source-backed JSON store, part/pivot/socket edits, undo/redo, validation before export, reimport exactly same semantic recipe. Никаких new fields в strict v1, не меняй compiler. Проверь `warden` и generated sample, отдели preview state от source. Напиши 3 e2e и unit tests.

**DoD:** import→edit→save→reimport, undo returns to baseline, animation sockets stay correct.

## WO-05 — Ritual scene parameterization

> Прочитай `12_SCENE_AUTHORING.md`, снимай baseline `Tower/voxel-lab` ritual screenshots. Классифицируй числа: algorithm constants vs artist parameters vs render defaults. Вынеси только осмысленные параметризуемые значения в typed presets/config без изменения default visuals/seed. Не создавай новый scene recipe если Building v3 уже способен это выразить. Покажи before/after capture/geometry stats. Не копируй game content в core engine.

**DoD:** screenshots close, deterministic seed, no Tower behaviour regressions.

## WO-06 — Streaming spike

> Прочитай `13_RUNTIME_STREAMING.md`. Создай локальный benchmark eager vs lazy vs predictive для 50/500/5000 instances с одинаковой геометрией и событиями. Отдельно измеряй сеть/parse/compile/mesh upload/GPU/main-thread. Не перехватывай JavaScript call stack. Верни data+graphs и Go/No-go решение. Не внедряй runtime scheduler без измеренного профита.

**DoD:** reproducible numbers and environment; justified recommendation.

## Код-ревью вопросы для каждого PR

- Повышается ли game-ready completion rate на реальном reference или это только новая абстракция?
- Сохраняется ли backward compatibility в JSON и API?
- Используются ли реальные package exports?
- Может ли агент исправить ошибку по JSON Pointer?
- Сцена/рендер действительно получены на Babylon?
- Сохранился ли semantic source после UI edits?
- Есть ли provenance/limits/proof или только «видимо работает»?
