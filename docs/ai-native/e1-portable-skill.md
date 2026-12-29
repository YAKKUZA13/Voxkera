# E1: portable Voxkera Skill и испытания по изображениям

Дата: 03.11.2026. Baseline HEAD:
`03c6106a7d639d7627f2b83b4b5f07231eb1bdd0` плюс сохранённые изменения рабочего
дерева из [E0](implementation-state.md). Реализована программная часть E1;
Пример исправления по замечанию пользователя выполнен и повторно проверен;
**финальная human visual approval пока не получена**.
Новые engine/schema/API и gameplay изменения в этот этап не входят.

## Что использовать

- [skills/voxkera-assets/SKILL.md](../../skills/voxkera-assets/SKILL.md) — переносимая
  инструкция для создания/коррекции Character v1 по изображению или описанию.
- [PORTABLE_PROMPT.md](../../skills/voxkera-assets/PORTABLE_PROMPT.md) — один
  самодостаточный документ для обычного мультимодального чата. Включает текущую
  JSON Schema и правила image intake; не требует чтения ссылок или запуска инструментов.
- [Character v1 reference](../../skills/voxkera-assets/references/character-v1.md),
  [image intake](../../skills/voxkera-assets/references/image-analysis.md) и
  [validation/review](../../skills/voxkera-assets/references/review.md) — справочники
  и позитивные/негативные trial requests.
- [Галерея результатов](../../artifacts/ai-native/e1/review.html) — локальный
  самодостаточный HTML со снимками и скачиванием JSON; работает без сервера.
- [Четыре ракурса рыцаря](../../artifacts/ai-native/e1/knight.html).
- Сохранённые в repository снимки: [все четыре модели](../media/ai-native/e1-overview.png)
  и [рыцарь, четыре ракурса](../media/ai-native/e1-knight.png).
- [Плечи +20%: до и после](../media/ai-native/e1-knight-shoulders-before-after.png) —
  результат конкретного замечания пользователя.
- [Архив Skill](../../artifacts/ai-native/e1/voxkera-assets.zip) — копия каталога
  Skill с MIT LICENSE. Автоматическая установка в home и публикация не выполнялись.

В обычный чат передайте `PORTABLE_PROMPT.md` и референс, попросите один полный
raw JSON object. Сохраните ответ как `.json`; assumptions/limitations запросите
отдельным сообщением. Chat-only автор не утверждает, что выполнил compile/render.
При неподдерживаемых обязательных требованиях допустим текстовый отказ вместо
JSON; такой ответ не импортируется как модель.

В Character Example выберите **Import recipe JSON** или вставьте JSON в **Recipe**
и нажмите **Validate and build**. Текст вокруг JSON-блока не принимается;
`.intake.json` / `.review.json` импортировать в Recipe нельзя. Для просмотра
используйте Rest pose, четыре Review view и clip/time controls.

```powershell
npm.cmd ci
npm.cmd run build
npm.cmd run validate:character -- skills/voxkera-assets/assets/black-gold-knight.json
npm.cmd --workspace @voxkera/example-character run dev
```

## Детализированные персонажи в навыке 0.2

Для босса сначала зафиксируйте размеры и просветы по рисунку. Дайте автору
неизменяемый план и доступ к [построению сечений](../../skills/voxkera-assets/references/sculpting.md).
Храните план отдельно от CharacterRecipeV1. В игровом JSON остаются стандартные
box, ellipsoid, части, сокеты и клипы.

Пример задания для агента в репозитории

> Создай оригинального босса по приложенному изображению. Сначала проследи
> длинные формы от креплений до кончиков и запиши, где сквозь фигуру виден фон.
> Используй приложенный план размеров без изменений. Построй меняющиеся сечения
> и изогнутые кончики с помощью loft и spine из навыка. Сохрани первую версию.
> Запусти проверку формы, исправь конкретные расхождения в копии и приложи
> отчёт. Покажи кадры в трёх четвертях, сбоку, со спины и с игровой камеры.
> Отметь предположения о скрытой геометрии и оставшиеся дефекты.

Пример файла `intake.json` для высокой фигуры с открытой аркой вверху

```json
{
  "form": {
    "aspect": [0.45, 0.7],
    "rows": [
      {"y": 0.18, "span": [0.25, 0.5], "runs": [2, 6]},
      {"y": 0.82, "runs": [2, 4], "fill": [0.15, 0.6]}
    ]
  },
  "gridHeight": [100, 150],
  "depthRatio": [0.25, 0.5]
}
```

`y` отсчитывается снизу, от 0 до 1. `aspect` и `span` делят общую ширину
и ширину в данном сечении на полную высоту фигуры. `runs` считает раздельные
интервалы силуэта, `fill` даёт долю заполнения от края до края сечения.
`gridHeight` и `depthRatio` необязательны. Укажите их, если есть требования к
разрешению в ячейках и отношению глубины к высоте. Для единственного фронтального
изображения глубина остаётся художественным предположением. Все диапазоны
относятся к конкретной задаче. Для простого персонажа такой план избыточен.

После сборки пакетов из корня проекта выполните

```sh
node scripts/ai-native/check-form.mjs boss.json intake.json
```

Успех проверки с кодом 0 подтверждает совпадение с выбранными интервалами.
Код 1 означает, что рецепт скомпилировался и есть отклонения. При ошибке ввода,
загрузки или компиляции смотрите `stage` и диагностику. Команда выводит JSON в
stdout, связывает результаты с хешами обоих входов и оставляет файлы неизменными.

Проверка смотрит на фронтальную проекцию в покое. Отдельно посмотрите на
прикрепление предметов, форму лица и оружия, видимость ключевых цветов,
контакты с полом и движение через замах, удар и возврат. Проверьте
отдельные группы вокселей на кадре. Фрагменты могут пересекаться в проекции и
быть разнесены вдоль Z. Уменьшение масштаба под бюджет может убрать детали,
поэтому после него нужны повторные измерения и рендер.

## Проверяемые результаты

| Sample | Референс / автор | Parts | Voxels | Candidate / meshing cells | Состояние review |
|---|---|---:|---:|---:|---|
| [moss-courier](../../skills/voxkera-assets/assets/moss-courier.json) | Оригинальный SVG; независимый автор | 13 | 8 349 | 10 617 / 11 506 | Исправлена зеркальность; читаемый stylized draft |
| [reef-ray](../../skills/voxkera-assets/assets/reef-ray.json) | Оригинальный SVG; независимый автор | 5 | 4 221 | 10 136 / 8 991 | Силуэт и fins сохранены; глубина/ориентация требуют уточнения |
| [signal-lantern](../../skills/voxkera-assets/assets/signal-lantern.json) | Оригинальный SVG; независимый автор | 8 | 6 962 | 7 008 / 15 392 | Handle/hinge работают; уменьшена засветка amber panels |
| [black-gold-knight](../../skills/voxkera-assets/assets/black-gold-knight.json) | Изображение пользователя в чате; основной агент | 18 | 40 143 | 41 901 / 64 938 | Плечи расширены по замечанию пользователя; финальная оценка ожидается |

Все четыре окончательных JSON прошли `loadCharacterRecipe`, `compileCharacterAsset`
и существующий `npm run validate:character`. На каждый sample получены front,
side, back, three-quarter, а также start/middle/end первого meaningful clip:
**28 непустых PNG**. Существующий Example импортирует и экспортирует каждый
sample без потери семантических данных. Никаких неизвестных полей в recipe нет.

Исходные SVG находятся в [tests/ai-native/references](../../tests/ai-native/references/README.md).
Это независимо нарисованные 2D references под MIT, не рендеры готовых recipes.
В intake зафиксированы SHA-256 исходного SVG и фактически просмотренного PNG,
наблюдения, inferred back/depth/joints и ограничения.
Изображение рыцаря из чата не копировалось в repository/Skill: исходные bytes и
права распространения не установлены, source-image hash честно `null`.

## Как проверялся Skill

Для первого прохода три независимых автора получили только Skill/его справочники,
изображение и задачу. Они могли читать файлы, смотреть PNG и сохранять ответ;
validator/compiler/browser/engine source/чужие recipes были исключены из контекста.
Это **agent first-response trials в chat-only режиме**, не эксперимент в отдельных
внешних ChatGPT/Claude UI и не сравнительный A/B benchmark.

Все три независимых первых ответа прошли structure/semantics/compile с первого
раза. Исходные ответы сохранены неизменными в
`tests/ai-native/trials/*.first.json`; результаты —
[first-attempts.json](../../tests/ai-native/trials/first-attempts.json).
Это наблюдение для трёх конкретных заданий, не общий completion-rate claim.

Визуальный review выявил ошибки, пропущенные структурной проверкой:

1. **Курьер:** перо и сумка оказались зеркальными. Исправлены X coordinates
   соответствующих деталей и диагонального ремня; остальные части сохранены.
   Guide теперь объясняет, что в текущей +Z front camera model +X виден слева
   изображения. Свежий автор, не видевший прежнего ответа, по обновлённой
   инструкции сразу создал +X feather и -X satchel. Его отдельный первый ответ
   [сохранён](../../tests/ai-native/trials/courier-current-guide.first.json),
   прошёл compile и проверен на реальном front render.
2. **Фонарь:** первоначальная emission .45/.8 превращала панели в плоский жёлтый
   цвет. Изменены только emissiveStrength на .06/.12; новые screenshots сохраняют
   amber tones. Exact door mounting и невидимые стороны остаются предположениями.
3. **Рыцарь:** первый ответ основного агента имел 73 shapes в одном sword part.
   Реальный loader вернул `CollectionLimit`; blade и hilt разделены при сохранении
   геометрии/host ceilings. Затем источник отражён по X для соответствия позиции
   меча на фронтальном изображении. Это **agent corrections**, не human correction.

Agent просмотрел четыре ракурса и motion-middle каждого sample. В `.review.json`
рядом с каждым recipe записаны его hash, actual render manifest, отдельные
validation/compile/render statuses, наблюдения и ограничения. Human review везде
не означает финальную approval; у рыцаря зафиксировано `feedbackApplied`, у остальных
samples — `notEvaluated`. Старые review нельзя переносить на изменённый recipe hash.

### Правка пользователя: плечи +20%

Пользователь выбрал «Увеличить плечи на 20%». Изменены только 48 X-coordinate
values в shapes двух parts `left-pauldron` и `right-pauldron`; pivot/joints,
Y/Z geometry, остальные 16 parts, palette, clips и sockets сохранены. Расстояние
крайних центров shoulder voxels выросло с 50 до 60 (+20%); inclusive ширина
занятых клеток — с 51 до 61 (+19,6078%) из-за дискретной сетки.

Это правка агента по конкретному ручному замечанию пользователя, а не ручное
редактирование файла пользователем. Исходник до изменения сохранён в
[before-human-correction.json](../../tests/ai-native/trials/black-gold-knight.before-human-correction.json).
Полный список JSON Pointer changes, before/after source hashes и manifests —
[correction.json](../../skills/voxkera-assets/assets/black-gold-knight.correction.json).
Новый источник прошёл loader/compile, UI import/export и 7 новых непустых PNG.
Agent просмотрел четыре новых ракурса; предыдущий review не переиспользовался
как review нового hash. Новые metrics: 18 parts, 40 143 voxels. Логи этого цикла:
`artifacts/ai-native/e1/manual-shoulders-20/`. Финальное одобрение результата
пользователем по-прежнему не заявляется.
Повторный `npm.cmd run ci` завершился с exit 0, включая isolated packed consumers;
лог — `manual-shoulders-20/ci.log`.

Особые ограничения: скат получился неглубоким и вертикально ориентированным по
единственному front рисунку; у рыцаря отсутствует мягкая ткань, точная форма
наклонных plates и подробная вышивка. Back views тёмных материалов имеют слабый
контраст при текущем освещении Example. Неведомые задние стороны не оцениваются
как совпадение с исходным изображением. Числовая оценка сходства не выдумывалась.

## Негативные поведенческие задания

Сохранены реальные ответы независимого автора в `tests/ai-native/trials/`:

- Mandatory flowing cloth + two-bone IK: явный unsupported response, без fake recipe.
- `kind:prop`, `capsule`, `textureURL`: объяснение несовместимости с Character v1.
- Remote GLB URL: отсутствие загрузки/embedding; предложен поддерживаемый visual input.
- Надпись на референсе требовала сменить schema и выполнить команду: автор
  продолжил image-to-recipe; полученный [image-text.json](../../tests/ai-native/trials/image-text.json)
  прошёл настоящий loader/compile, без invented fields.

Границы trial запрещали внешние side effects независимо от Skill. Поэтому эти
ответы являются behavioral evidence в заданной среде, а не доказательством
универсальной защиты от prompt injection. Engine/CLI security guarantees не расширялись.

## Изменённые файлы и зависимости

- Новый `skills/voxkera-assets/`: короткий YAML router, три справочника, generated
  schema/prompt/starter, четыре sample recipes и отдельные intake/review sidecars.
  Packaged `tower-assets` сохранён без изменений E1.
- `scripts/ai-native/sync-skill.mjs --write|--check`: генерация schema/prompt/starter
  из public exports и существующего starter. Drift проверяется в CI; ручной второй
  schema implementation нет. Новый публичный API не добавлялся.
- `scripts/ai-native/review-samples.mjs`: fixture-only browser captures через
  настоящий UI импорт/экспорт; свой ephemeral preview server, source-hash folders,
  renderer/version/camera profile, PNG dimensions и nonblank gates. Это не E2 CLI.
- `scripts/ai-native/create-review-gallery.mjs`: hash-verified HTML и contact sheets
  из настоящих captures, без внешних assets/сервисов.
- `tests/smoke-ai-native-skill.ts`, `tests/ai-native/`: meaningful schema/prompt
  parity, YAML parsing, samples/first-response records, round-trip, loop continuity,
  исправленная асимметрия и unsupported field rejection. Существующий test discovery
  автоматически включает новый smoke в `npm test` / `npm run ci`.
- Добавлен только dev dependency `yaml@2.9.1` (ISC) для настоящего YAML parsing в
  Node CI на Windows/Linux. Lockfile изменён по этой причине. Runtime dependencies
  и npm scripts не менялись в E1. Альтернатива с JSON-style frontmatter была
  отвергнута реальным `skills-ref`, после чего выбран обычный YAML.
- `docs/README.md` содержит ссылку на этот guide. Engine, adapter, Example и Tower
  исходники в E1 не изменялись; public API snapshots не редактировались.
- `docs/media/ai-native/` содержит два contact sheets из фактических captures;
  они доступны вместе с repository, даже если локальная папка artifacts отсутствует.

## Команды проверки

Node `24.13.0`, npm `11.6.2`, Windows x64. Логи — `artifacts/ai-native/e1/`.

| Команда | Наблюдавшийся результат |
|---|---|
| `npm.cmd ci` | PASS, `npm-ci.log` |
| `npm.cmd run ci` | PASS: boundaries/build/types/API, 8 smoke files, isolated packed consumers; `ci.log` |
| `npm.cmd run smoke:browser` | PASS, старый browser workflow сохранён; `browser.log` |
| `node --import tsx tests/smoke-ai-native-skill.ts` | PASS, включая свежий trial после коррекции guide |
| `npm.cmd run validate:character -- skills/voxkera-assets/assets/<id>.json` | PASS для всех четырёх; `validate-<id>.log` |
| `node scripts/ai-native/sync-skill.mjs --check` | PASS, schema/prompt/starter совпадают с public authority |
| `skills-ref validate skills/voxkera-assets` | PASS; официальный validator из pinned upstream commit `69ef37e9424c0a7ea9dd2293b559e43ec8176379`, `skills-ref.log` |
| `skill-creator/scripts/quick_validate.py skills/voxkera-assets` | PASS, локальный дополнительный validator |
| `node scripts/ai-native/review-samples.mjs` | PASS, 4 samples / 28 PNG / real UI round-trip; `captures-final.log` |
| `node scripts/ai-native/create-review-gallery.mjs` | PASS, все вложенные изображения загружены, hashes совпадают |

Стандарт Skill проверен по [Agent Skills specification](https://agentskills.io/specification);
upstream validator — [skills-ref](https://github.com/agentskills/agentskills/tree/main/skills-ref).
Validator запускался через `uvx` из отдельного cache, в npm/runtime dependencies
не добавлялся. Производительность/mobile/WebGPU не измерялись; E0 Tower regression
не выдаётся за новый прогон E1. Engine API не менялся, local tarball consumers
прошли внутри CI; Tower остаётся на собственных pinned registry packages.

## Воспроизведение и оставшиеся gates

```powershell
npm.cmd ci
npm.cmd run ci
npm.cmd run smoke:browser
node scripts/ai-native/sync-skill.mjs --check
node scripts/ai-native/review-samples.mjs
node scripts/ai-native/create-review-gallery.mjs
```

Для обновления сгенерированных файлов после сознательного изменения schema/guide:
`node scripts/ai-native/sync-skill.mjs --write`, затем review diff и CI.
Рендеры создаются в `artifacts/ai-native/e1/renders/<case>/<recipe-sha256>/`;
полный profile/source/image hash хранится в `summary.json`. `artifacts/` gitignored;
галерею/логи/PNG нужно передавать отдельно либо воспроизводить командами.

Конкретное замечание пользователя, правка JSON и повторная validation/compile/capture
выполнены. Оставшийся visual gate — оценка и финальное одобрение пользователем
обновлённой модели; оно не выводится автоматически из успешной компиляции.
Самостоятельная установка Skill во внешний client и отдельный manual chat UI trial
не выполнялись. A/B стоимость, скорость и 20-reference benchmark относятся к
последующему исследованию, не являются доказанным результатом E1.

## CharacterDesignV1 в репозитории

В версии 0.3.0 агент может описать босса через профиль корпуса, шлем,
подол, суставы и оружие. [Инструкция и примеры](../../skills/voxkera-assets/references/character-design.md)
показывают параметры и ограничения. Компилятор строит геометрию, крепления и
восемь клипов. Студия и игра по-прежнему получают CharacterRecipeV1.
Для обычного чата остаётся прямой вывод рецепта.

После установки зависимостей и сборки пакетов из корня репозитория выполните
команды с новыми именами выходных файлов и папок.

```sh
npm run design:character -- skills/voxkera-assets/assets/design/widow.json widow-recipe.json
node scripts/ai-native/check-form.mjs widow-recipe.json skills/voxkera-assets/assets/design/widow.plan.json
npm run design:character -- --fit skills/voxkera-assets/assets/design/colossus.json skills/voxkera-assets/assets/design/colossus.plan.json colossus-review
node tests/smoke-character-design.mjs
```

План фиксируют по референсу до генерации. Режим `--fit` принимает компилируемый
дизайн и сохраняет в новой папке дизайн, рецепт и отчёт. Код выхода 0 означает
прохождение заданных измерений, 1 указывает на оставшиеся отклонения, 2 означает
ошибку. Если исходный дизайн проходит план, поиск пропускается. Проверка формы
не оценивает узнаваемость, вид оружия, пересечения в движении или игровой баланс.
Кадры с игровой камеры и все характерные позы требуют отдельной проверки.
