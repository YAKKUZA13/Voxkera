# ИНСТРУКЦИЯ ИСПОЛНИТЕЛЮ: Voxkera AI-native Authoring

## Контекст и цель

Ты работаешь **в клоне https://github.com/YAKKUZA13/Voxkera**. Задача — построить проверяемый путь `reference image → Chat/Agent Skill → CharacterRecipeV1 JSON → валидатор/компилятор → существующий Babylon character example → визуальный review`. Не переписывай Voxkera; используй публичные API и не ломай Tower. Рабочие документы в `docs/ai-native/`.

## ПЕРВОЕ ДЕЙСТВИЕ: ревизия текущего состояния

```bash
git status --short
git rev-parse HEAD
node --version
npm --version
npm ci
npm run ci
npm run smoke:browser  # после настройки Playwright Chromium; при отсутствии зависимости отдельно отметить
```

Сверь реальный `package.json` и npm scripts: в опубликованном 0.1.0 root требует Node >=24, npm 11.6.2, `npm run ci` и `npm run smoke:browser`. Не изменяй package-lock «для красоты». Если команды изменились, используй текущие аналоги.

Затем проинспектируй:

- `packages/engine-recipe/src/character-schema.ts` → `characterRecipeSchema`, `characterRecipeJsonSchema`.
- `packages/engine-recipe/src/character-validate.ts` → `loadCharacterRecipe`, `validateCharacterRecipe`, ceiling.
- `packages/engine-recipe/src/types.ts`, `compile.ts`, `index.ts` → отдельный `RecipeV3`, несовместимый по синтаксису с Character v1.
- `packages/voxel-core/` → `compileCharacterAsset`, координаты, семплинг анимаций.
- `packages/voxel-babylon/` → template/instances/rig/sockets и их dispose.
- `examples/character/` → UI и текущее сохранение/загрузка JSON.
- `packages/engine-recipe/skills/tower-assets/SKILL.md` → baseline для нового skill.
- `tests/fixtures/warden.json` и тесты → regression baseline.
- `docs/character-contract.md` и `docs/public-api.md` → публичные обещания.

**Сохрани инвентаризацию** в `docs/ai-native/implementation-state.md`: `baseline commit`, найденные экспорты и файлы, что уже сделано, что не сделано, несовместимости плана с текущей веткой.

## Запреты

1. Не меняй формат `formatVersion:1, kind:'character'` без отдельной ADR и миграций.
2. Не применяй «пример Recipe v2 из переписки» как существующую схему.
3. Не путай Building `format_version:3` с Character `formatVersion:1`.
4. Не допускай AI-authored исполняемых выражений/функций в JSON.
5. Не внедряй runtime алгоритмы в игру Tower, если их место — в engine.
6. Не добавляй облачный генератор, платный API или требование GPU-сервера в P0.
7. Не выдавай валидность JSON за визуальное сходство.
8. Не объявляй работу выполненной без running tests/доказательств.
9. Не правь вручную public API snapshots ради зелёного CI; изменения API должны быть осознанными.
10. Не применяй лицензированную чужую реализацию без проверки лицензии и атрибуции.

## Рабочие PR в порядке выполнения

**PR-0** (обязательный): audit, базовые показатели и repository integration plan. Минимальные исправления только если мешают P0; отдельные commits.

**PR-1**: `skills/voxkera-assets/` portable skill, которая выдаёт **строго CharacterRecipeV1**, примеры на основе реальных schema/fixtures, позитивные/негативные промпты, инструкция импорта. Докажи генерацию из хотя бы 3 референсов и ручную визуальную проверку.

**PR-2**: CLI `validate` (на основе публичных экспортов) + машиночитаемые diagnostics + contract tests. Затем `inspect` и `render`, если доступен браузерный capture harness. Сохранение deterministic views.

**PR-3**: Studio minimum round-trip, части/pivots/sockets, selection, undo/redo, layout, schema-aware feedback. Никаких silent data loss.

Дальнейшие PR — по backlog, после продуктовой оценки.

## Общий алгоритм для каждой задачи

1. Прочитай относящийся SPEC полностью; проверь спорные утверждения по исходникам.
2. Составь список изменяемых файлов, зависимостей и тестов.
3. Сделай минимальный тест, воспроизводящий требование, затем реализацию.
4. Запусти `npm run ci`, дополнительные e2e/screenshot проверки (если доступно), benchmark только при performance-изменениях.
5. Опиши результат: изменение, команда проверки, файлы артефактов, отклонения, незакрытые риски.
6. Если текущая кодовая база противоречит SPEC, **задокументируй** и выбери обратно совместимый вариант, не импровизируй новый публичный API.

## Definition of Done для первого цикла

- [ ] Публичные npm consumers и Tower regression не сломаны.
- [ ] Новый SKILL имеет валидный YAML frontmatter по agentskills.io.
- [ ] При генерации модели не используются неизвестные поля.
- [ ] `loadCharacterRecipe` подтверждает структуру и семантику.
- [ ] `compileCharacterAsset` подтверждает исполнение геометрии, не только JSON.
- [ ] Есть минимум front/side/back/three-quarter screenshot и отчёт по ограничениям/визуальному сходству.
- [ ] Имеется пример человеческого ручного исправления + повторная валидация.
- [ ] Документы показывают precise baseline commit и pass/fail, без фразы «всё работает» без логов.

## Шаблон отчёта агента

```text
BASELINE_COMMIT:
CHANGED_FILES:
IMPLEMENTED / NOT_IMPLEMENTED:
COMMANDS_EXECUTED:
STRUCTURAL_VALIDATION:
COMPILATION:
BROWSER_SCREENSHOTS:
FIDELITY_REVIEW (human / agent / not evaluated):
RUNTIME_PERF (measured / not measured):
COMPATIBILITY:
RISKS_AND_NEXT_ACTION:
```
