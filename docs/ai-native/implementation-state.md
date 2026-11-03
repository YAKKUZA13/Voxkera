# AI-native authoring: E0 / WO-00, исходное состояние

Продолжение разработки: [E1 — portable Skill и реальные trial results](e1-portable-skill.md).
Ниже сохранён исторический baseline E0.

Проверено 03.11.2026. Выполнен первый обязательный этап из
[00_AGENT_START_HERE](../voxkera_ai_native_spec/00_AGENT_START_HERE.md) и
[WO-00](../voxkera_ai_native_spec/17_AGENT_WORK_ORDERS.md).
Следующий этап — E1 / portable Skill. Полный первый reference-to-asset цикл ещё не выполнен.

## Baseline и границы проверки

- Workspace: `D:\projeckt\Voxkera`.
- Baseline commit: `03c6106a7d639d7627f2b83b4b5f07231eb1bdd0`.
- Тестировалось **рабочее дерево поверх этого commit**, а не чистый HEAD.
  До начала работы уже были изменения в 16 tracked-файлах и 8 untracked-путей
  (один из них — весь spec pack). Начальный список и tracked diff сохранены в
  `artifacts/ai-native/baseline-2026-11-03/initial-status.txt` и `initial-tracked.patch`.
  Они включают готовящийся чатовый авторинг, `copper-owl` и API snapshots.
- Node `v24.13.0`, npm `11.6.2`, Windows `10.0.19045`, x64.
- Все шесть engine packages имеют локальную версию `0.1.0`. Локальные изменения
  не доказывают наличие новых функций в опубликованном npm `0.1.0`.
- `package-lock.json` не изменялся; SHA-256:
  `b6663d3e0850e29e90d600cc9504edf2d4522a76eae6e050bb553e6c7ae016ab`.
- Исходный spec pack сохранён по предоставленному пути `docs/voxkera_ai_native_spec/`.
  Рабочие отчёты находятся в `docs/ai-native/`; ссылки из плана адаптированы к
  фактическому расположению, второй расходящейся копии спецификации нет.

## Команды и результаты

Логи ниже находятся в `artifacts/ai-native/baseline-2026-11-03/`.

| Команда | Результат | Доказательство |
|---|---|---|
| `git status --short`, `git rev-parse HEAD`, `node --version`, `npm.cmd --version` | Исходное дерево и окружение зафиксированы | `initial-status.txt`, этот отчёт, `inventory.json` |
| `npm.cmd ci` | PASS, exit 0; 28 packages added, 36 audited | `npm-ci.log` |
| `npm.cmd run ci` | PASS, exit 0 | `ci.log` |
| `npm.cmd run smoke:browser` | PASS, exit 0; production bundle и чатовый round-trip | `browser.log`; `artifacts/browser/report.json` |
| `npm.cmd run validate:character -- tests/fixtures/warden.json` | PASS, структура + семантика + compile | `validate-warden.log` |
| `npm.cmd run validate:character -- docs/voxkera_ai_native_spec/examples/character-v1-starter.json` | PASS, структура + семантика + compile | `validate-spec-starter.log` |
| `node scripts/ai-native/audit-baseline.mjs baseline-2026-11-03` | PASS, 9 файлов Character + Building v3 + 4 PNG | `audit.log`, `inventory.json`, `fixtures.json`, `summary.json` |
| `node --check scripts/ai-native/audit-baseline.mjs` | PASS | Синтаксис audit script |
| `git diff --check` | PASS | Проверка diff |
| Tower: `npm.cmd run smoke:rts` | PASS, все 9 regression scripts | `tower-rts.log` |
| Tower: `npm.cmd run smoke:rts:browser` | PASS, input / строительство / AI / spells / resize / cleanup | `tower-browser.log` |

`ci` включает package boundaries, сборку всех пакетов и Character Example,
typecheck, проверку declarations/API, 7 smoke-файлов и isolated tarball consumers.
Packed smoke проверяет JS runtime, public roots, запрет deep imports,
TypeScript NodeNext/Bundler, legacy TypeScript и production browser bundle.
API snapshots в этом этапе не обновлялись.

Baseline diagnostics: `npm ci` сообщил 1 moderate и 1 high vulnerability;
triage зависимостей в E0 не выполнялся, `audit fix` не запускался.
Vite выдал предупреждения об аннотациях в Zod и размере bundle; CI завершился с exit 0.

## Пакеты и публичная поверхность

Полные имена экспортов и SHA-256 declarations сохранены в `inventory.json`;
текущий [public-api.md](../public-api.md) прошёл `check:api` без изменений.
Количество ниже включает TypeScript types, а не только runtime functions.

| Package | Экспорты | Зависимости между пакетами | Роль |
|---|---:|---|---|
| `@voxkera/engine-recipe` | 64 | Zod `4.6.7` | Character schema/validation и Building compiler |
| `@voxkera/engine-terrain` | 12 | Нет | Terrain/navigation |
| `@voxkera/engine-scene` | 29 | Нет | Renderer-independent scene kit |
| `@voxkera/voxel-core` | 88 | `engine-recipe` | Geometry/compiler/animation |
| `@voxkera/voxel-babylon` | 106 | `voxel-core`; Babylon peer `7.54.3` | Templates/instances/rig/materials |
| `@voxkera/scene-babylon` | 7 | `engine-scene`; Babylon peer `7.54.3` | Scene adapter |

Каждый package предоставляет только root `.`; `src` и `dist` subpaths закрыты.
Pure packages не зависят от Babylon. Boundary check проверил 49 source files,
циклы и обратные импорты в игру не найдены.

## Матрица контрактов и реальные API

| Аспект | Character v1 | Building v3 |
|---|---|---|
| Вход | `formatVersion:1`, `kind:'character'` | `format_version:3`, `units[]` |
| Тип | `CharacterRecipeV1` из `character-schema.ts` | `RecipeV3` из `types.ts` |
| Структура | `characterRecipeSchema` (strict Zod), `characterRecipeJsonSchema()` (2020-12) | `loadRecipe(string)` проверяет object/version/units, может бросать исключения |
| Семантика | `loadCharacterRecipe(string)` / `validateCharacterRecipe(unknown)` → discriminated result | `compile(recipe, registry)` → `CompileResult`; нет Character-equivalent strict Zod schema |
| Компиляция | `compileCharacterAsset(unknown)` → `{ok,asset}` либо `{ok:false,errors}` | `compile(RecipeV3, PrimitiveRegistry)` → плоский `Recipe` v2 |
| Выход | `asset.character`, `asset.recipe`, `asset.metrics` | `recipe.parts`, placements, annotations/groups |
| Вращения | Rest-relative Euler YXZ, radians `[X,Y,Z]` | Euler YXZ, degrees |
| Metadata | Только существующий `quality`; provenance/review отдельно | Не подмешивать Character-поля |

Исходники Character: `packages/engine-recipe/src/character-schema.ts`,
`character-validate.ts`, `index.ts`; compiler:
`packages/voxel-core/src/character-asset.ts`; sampler/player:
`character-animation.ts`, `character-animator.ts`.
Building: `packages/engine-recipe/src/types.ts`, `compile.ts`, `index.ts`.

Подтверждённые ограничения Character:

- Только `box` и `ellipsoid`; неизвестные поля отвергаются на всех schema objects.
- X вправо, Y вверх, +Z вперёд; geometry/pivots/sockets — absolute model-grid
  coordinates; box min/max включительны, при пересечении shapes одного part побеждает последний цвет.
- Ровно один root, существующие parent/color/socket/track references, без циклов;
  порядок объявления parent произвольный.
- `parts[].shapes: []`, `sockets: []`, `clips: []` допустимы; суммарная геометрия
  должна быть непустой. Слишком малый ellipsoid может пройти семантику, но не compile.
- JSON ceiling — **1 000 000 JS string characters**, не входных UTF-8 bytes.
  Текущий validation script читает весь файл до loader; отдельный byte guard — задача E2.
- Host ceilings: 128 parts, 64 shapes/part, 128 sockets, 32 clips, 128 tracks/clip,
  256 keys/track, 8192 keys total, palette ≤32, 128 events/clip.
- Candidate cells ≤250 000; meshing cells ≤250 000; voxels ≤100 000.
  Asset budget может только ужесточать потолки. Meshing считает полный AABB каждого part.
- Clip keys требуют `time`, `rotation` и `translation`; interpolation `linear|step`;
  times возрастают, loop wrap/nonloop clamp; линейная Euler interpolation покомпонентная.
- Errors содержат `path`, `code`, `message`; `severity` и suggested action из
  будущего tooling contract пока отсутствуют.

## Runtime, Example и lifecycle

`createCharacterAssetTemplate(scene, compiledAsset)` экспортируется через
`@voxkera/voxel-babylon`. Один template владеет shared geometry/materials;
`instantiate()` даёт независимые parts/sockets/pose. Закрытие template прекращает
spawn, живые instances продолжают работать до disposal. Convenience
`createCharacterAssetRig` создаёт instance и сразу закрывает template.

`character-template.ts`, `character-rig-handle.ts`, `character-asset-rig.ts`
реализуют этот lifecycle. Есть `play`, `advance`, `stop`, `sampleClip`, `attach`,
idempotent `dispose`; attachment следует за socket, anchor/grip учитывается.
Smoke проверил 100 shared actors, независимые poses, markers/completion,
animated socket attachments и возврат ресурсов к baseline, включая разные disposal orders.

`examples/character/src/character-lab.ts` уже предоставляет JSON editor,
validate/build, raw/fenced chat import, file import, canonical export,
prompt/feedback download, part picking, socket inspector, exploded view,
clip/time controls и четыре review camera presets. Ошибка не заменяет последний
валидный preview; late fixture response не перезаписывает новый ввод.
`chat-io.ts` принимает только raw JSON или единственный whole-response fence.
`main.ts` предоставляет существующие `__voxkeraDiagnostics`, `__voxkeraRemount`,
`__voxkeraDispose`; readiness также отмечается `body.dataset.characterReady`.

Это ещё не source-backed Studio: изменения pivots/shapes/sockets через typed
commands, undo/redo, conflict detection и semantic edit round-trip не реализованы.
Экспорт сохраняет валидный текущий input; существующие pose/selection controls
не являются редактированием исходного recipe.

## Полный аудит существующих samples

9 JSON files, 6 разных исходников; все прошли loader и compiler.
Подробные source hashes, byte lengths и результаты — `fixtures.json`.

| Recipe | Parts | Voxels | Candidate | Meshing | Расположение |
|---|---:|---:|---:|---:|---|
| `warden` | 11 | 353 | 620 | 646 | `tests/fixtures` и `examples/character/public/characters` |
| `lantern-beetle` | 7 | 163 | 500 | 497 | Те же два каталога |
| `rune-sword` | 1 | 39 | 39 | 140 | Те же два каталога |
| `copper-owl` | 7 | 383 | 790 | 861 | `examples/character/public/characters` |
| `starter-creature` | 2 | 63 | 155 | 161 | `packages/engine-recipe/skills/tower-assets/assets/starter.json` |
| `ForestBuddy` | 4 | 212 | 600 | 596 | `docs/voxkera_ai_native_spec/examples/character-v1-starter.json` |

Три regression fixture совпадают byte-for-byte со served public и built dist
copies. Самостоятельных Building v3 JSON fixtures в проверенном корпусе нет;
audit script использовал сохранённый `building-v3-input.json` с одним `box`,
реальным `VoxelStampRegistry`, `loadRecipe` и `compile`. Результат — один part,
`format_version:2`; это synthetic compatibility probe, не визуальный Building test.

## Warden: render baseline и review

Fixture SHA-256: `fb15b4de13c6a8d0f5c95220a50d37813e8d8d53d5868bdcc640f1328a27aff5`.
Preview запущен из текущего production bundle на собственном ephemeral localhost
port; URL и `testedWorkspace` записаны в `summary.json`. Served source hash проверен.

Playwright `1.56.1`, установленный Chrome `156.0.8078.80`, WebGL 2 / ANGLE
SwiftShader; viewport 1600×900, DPR 1, canvas PNG 1250×900. Animation выключена,
выбран rest pose, socket markers/explode оставлены в исходном отключённом состоянии;
после смены камеры ожидаются минимум три rendered frames.
Это фиксированный local review profile, не cross-platform golden identity guarantee.

| View | PNG | Non-background samples | Colors |
|---|---|---:|---:|
| front | [warden-front.png](../../artifacts/ai-native/baseline-2026-11-03/warden-front.png) | 56 718 | 76 |
| side | [warden-side.png](../../artifacts/ai-native/baseline-2026-11-03/warden-side.png) | 38 070 | 61 |
| back | [warden-back.png](../../artifacts/ai-native/baseline-2026-11-03/warden-back.png) | 56 718 | 41 |
| three-quarter | [warden-three-quarter.png](../../artifacts/ai-native/baseline-2026-11-03/warden-three-quarter.png) | 65 971 | 217 |

Проверены PNG dimensions, nonblank pixel gate и различные hashes четырёх видов.
Console/network/runtime errors: 0. Agent просмотрел все четыре PNG: вся модель
попадает в кадр; видны humanoid silhouette, helmet crest, контрастная нагрудная
деталь и отдельные ноги. Задний вид темнее переднего из-за текущего освещения;
это ограничение review baseline, не повод менять renderer в audit.
Внешнего reference image нет: fidelity `notEvaluated`, human approval
`notEvaluated`, runtime performance `notMeasured`. Screenshot counts не являются FPS/GPU benchmark.

## Tower compatibility

Проверен соседний `D:\projeckt\Tower`, HEAD
`df56e2cf34a50e6b51f44e803eac67fab7fbfbb0`, с его существующими двумя modified
files. Его исходники не менялись в E0. Девять RTS smoke scripts и browser smoke
завершились успешно. Artifact check подтвердил шесть установленных registry
packages `0.1.0`, один Babylon, отсутствие source/workspace/deep imports (237 files).

Это проверка текущего Tower на его pinned dependencies. Она **не означает**, что
Tower был переведён на новые локальные tarballs Voxkera. Изолированный consumer
текущих local tarballs проверен внутри Voxkera CI; при следующем изменении engine
потребуется отдельный candidate-artifact consumer gate для Tower.

## Расхождения SPEC и рабочего дерева

1. Spec pack исходно не проводил local checkout; здесь есть незакоммиченный
   `createCharacterAuthoringPrompt`, `author:character`, chat import/export и
   соответствующий smoke. Их следует использовать, не создавать второй prompt/API.
   Уже изменённый до E0 API snapshot согласован с рабочим деревом, но чистый HEAD
   и опубликованный npm — отдельные baselines.
2. Spec-файл starter помечен как непроверенный: теперь он действительно прошёл
   loader/compile (212 voxels), но screenshot/fidelity для него пока не проводились.
3. Spec просит JSON fence с последующим report. Существующий `readChatRecipe`
   отвергает response с prose вне fence. В E1 импортировать только JSON payload,
   а report сохранять отдельно; не ослаблять строгий core loader.
4. `validate:character` уже существует и выполняет compile, а не одну structural
   validation. Общего `validate <file> --type character-v1 --json` пока нет;
   usage/IO/byte ceiling/exit codes нужно реализовать в E2 поверх root exports.
5. Временные URL `?fixture=...&review=1`, `__voxkeraTest`, `renderStableFrame`
   из spec — предложения, не существующий API. E0 переиспользует текущие UI controls.
6. `tower-assets` в рабочем дереве уже generic по содержимому; Tower-specific
   осталось историческое имя. Создавать renderer/gameplay или копировать Tower
   builders для нового skill не требуется.
7. Отсутствуют production `skills/voxkera-assets/`, 3 reference-derived trials,
   intake/review sidecars, человеческая коррекция и её повторная валидация.
   Наличие старых fixtures и `copper-owl` эти gates не закрывает.

## План интеграции после E0

Изменены только новый audit script и этот отчёт; engine/schema/API/gameplay не
менялись. Минимальных исправлений, блокирующих P0, не потребовалось.

| Этап | Файлы и зависимости | Проверка / gate |
|---|---|---|
| E0 (этот этап) | `scripts/ai-native/audit-baseline.mjs`, `docs/ai-native/implementation-state.md`; existing public roots, Vite, Playwright, PNG gate | CI + browser + corpus + четыре warden PNG + Tower regression |
| E1 / WO-01 | Новый `skills/voxkera-assets/{SKILL.md,references,assets}`, portable prompt, `tests/smoke-ai-native-samples.ts`; при необходимости расширение существующего `scripts/export-character-authoring.ts` | Frontmatter validator, schema-aligned sample tests, 3 reference trials, 4 views/sample, отдельный review и один human correction |
| E2 / WO-02 | `scripts/ai-native/validate.mts`, CLI contract tests и packed consumer test; только `engine-recipe`/`voxel-core` public roots | 10 negative cases, byte ceiling до чтения/parse, deterministic JSON diagnostics, exit codes, warden pass |
| E2 / WO-03 | Повторно использовать проверенные E0 camera/readiness/nonblank steps; расширить существующий Character Example только при необходимости | Recipe-hash output directories, renderer/source manifest, четыре fixed views, errors сохраняются отдельно |
| E3 / WO-04 | Store/commands в `examples/character/src/`, unit/e2e tests | Source edits + undo/redo + import/edit/export/reimport, без silent data loss |

E1 не требует нового workspace package или npm dependency. Старый packaged
`tower-assets` сохраняется; переносимые инварианты (dialects, coordinates,
budget, shared-template ownership, честные verification claims) переиспользуются.
Новый skill добавляет reference intake, uncertainty sidecars и bounded correction;
обновление package delivery — отдельное осознанное решение, без автоматической
установки в home. Изменять публичную schema или API для E1 не требуется.
E4–E6 остаются за первым проверенным authoring cycle.

## Воспроизведение

В PowerShell из корня Voxkera (build и capture выполняются последовательно):

```powershell
npm.cmd ci
npm.cmd run ci
npm.cmd run smoke:browser
node scripts/ai-native/audit-baseline.mjs baseline-recheck
```

Audit script использует существующие public exports, создаёт inventory/schema,
проверяет существующий corpus и synthetic Building recipe, снимает четыре вида
warden. Success manifest появляется только после завершения всех проверок;
fidelity/human/perf не объявляются пройденными. Новая папка `baseline-recheck`
позволяет сохранить исходные артефакты этого запуска. `artifacts/` gitignored:
перед передачей результатов другой машине их нужно сохранить отдельно или повторить команды.
