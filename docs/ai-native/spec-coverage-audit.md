# Сверка всей спецификации с реализацией — 2026-11-04

Проверенная исходная ревизия: `7c202fa`. Прочитаны основной SPEC, документы
00–23, инструкции, предлагаемые Skill/справочники/шаблон/пример в
`docs/voxkera_ai_native_spec/`. Сопоставлены исходники Voxkera, Tower-local
Outliner, исследовательская ветка и сохранённые результаты. Это аудит покрытия,
а не новое визуальное одобрение или новый performance-эксперимент.

**Вывод:** минимальные вертикальные срезы E0–E4 реализованы, но полная
спецификация продукта не выполнена. Доход до E6-04 в backlog не означает
завершение разработки. E5 преимущественно исследование/RFC, E6 — отдельный
стенд и экспериментальные модули; они не стали единой системой движка/Studio.
Предыдущая сводка недостаточно ясно различала эти уровни готовности.

Последующее выполнение: первый пункт очереди (SPEC-08/20) реализован в
[render-review.md](render-review.md). Таблица ниже сохраняет исходные результаты
аудита; отмеченные render-пробелы закрыты в описанном там объёме.
Пункт 2 теперь реализован в [review-project.md](review-project.md): сохраняемый
проект, source/context-bound decisions, issues/evidence, оригинал только по opt-in,
журнал и лимит agent-попыток. Pilot infrastructure SPEC-22 теперь подготовлена в
[evaluation-pilot.md](evaluation-pilot.md): 12 собственных иллюстраций, планы A/B
и отдельной C, валидаторы и анонимная форма. Само исследование не выполнено:
модель ещё не выбрана, признаки не утверждены независимым человеком, реальных
прогонов/оценок нет. Source animation editor теперь реализован в
[studio.md](studio.md#spec-020910-follow-up-animation-source-editor): clips/tracks/
keys/events, история и round-trip. Структурные операции parts/sockets также
реализованы в [studio-structure.md](studio-structure.md). Следующий инженерный
split/merge с сохранением transforms и связей реализован в
[studio-topology.md](studio-topology.md). Игровой consumer нового Studio-ассета
реализован как [Copper Relay](game-consumer.md). Следующий шаг — расширение Scene Studio.

## Как читать статусы

- **Реализовано:** проверяемая работающая возможность в указанном объёме.
- **Частично:** базовый путь есть, но более широкий контракт документа не закрыт.
- **Прототип / RFC:** результат исследования существует; пользовательская функция
  или поддерживаемый публичный контракт из этого автоматически не следуют.
- **Не реализовано:** соответствующий путь/доказательство не найден.
- **Условно / позже:** документ прямо требует обоснования, отдельного RFC или
  относит возможность к будущему. Это не обязательный дефект MVP.

Не назначаем процент готовности: документы смешивают обязательные требования,
желательные проверки, примеры интерфейсов и условные исследования.

## Покрытие документов

| SPEC | Что подтверждено | Что остаётся |
| --- | --- | --- |
| 00, SPEC: сквозной путь | Skill → v1 → CLI → Babylon → исправление исходника работает | Нет завершённой демонстрации всего нового reference-to-game пути с одобренным результатом; нет launch-видео из PRD |
| 01: исследовательские гипотезы | Сняты локальные технические данные, есть исходный baseline | H1/H2 о выигрышах времени/стоимости и game-ready качестве не доказаны; технические проверки их не заменяют |
| 02: US-01/02/03/04 | Portable prompt, импорт, диагностические указатели, четыре камеры, исходные правки и round-trip | Visual approval образцов не завершён; критерии целевого игрового масштаба и всего delivery-пути закрыты частично |
| 02: US-05/06/07/08 | Публичные templates/instances, review project и отдельный playable Copper Relay с новым Studio-export, общим hash, анимацией и вложением | Новый пример не является production-интеграцией в Tower или независимым визуальным одобрением; обе границы сохраняются |
| 03: границы / ADR-001/002/003/005/006/007/008 | Схемы и корни пакетов сохранены, исходник является источником истины, статусы не приравниваются к сходству | Общего маршрутизатора Character/Building для authoring нет; не следует добавлять новый пакет ради одной обёртки |
| 03 ADR-004, 05: provenance, состояния | Реализован review project: source/context hashes, intake/features/issues, PNG evidence, импорт/экспорт, устаревание решения и неподтверждённые imported claims | Старые E1 sidecar остаются отдельными историческими отчётами; независимое визуальное одобрение не получено |
| 05: bounded correction / delivery | baseHash-команды, сохраняемый журнал, лимит 8 current-hash agent-попыток, включая rejected/no-op; пример плеч +20% | Решение об улучшении/остановке по качеству принимает человек/агент; автоматический судья сходства не реализован и не подменяется счётчиком |
| 06: portable/executable Skill | Реальная схема синхронизирована, положительные/отрицательные trials, skills-ref проверялся | Нет полноценного контрольного исследования; отдельный обычный chat-UI smoke/внешний клиент не проверен |
| 07: validator/compiler | Строгая схема, graph/bytes/UTF-8/budgets, реальные compile errors | Нет указанного общего 1000+ valid/invalid recipe fuzz-прогона с timeout/crash monitoring; 100 историй правок — другой тест |
| 07: diagnostics | stage, path, code, severity и детерминированный вывод в CLI | Поле suggested action не оформлено общим контрактом; унификация помощи по ошибкам неполная |
| 08: камеры / профиль | Нейтральный/силуэтный/albedo passes, 5 ортографических ракурсов, RTS review camera, actual 64/128 WebGL buffers и hash manifests | Человеческая оценка читаемости/сходства остаётся открытой; один RTS preset не равен камере любой игры |
| 08: pose stress / visual gates | Универсальная quarter-pose matrix всех клипов, dummy sockets, finite transforms, exact rest reset и montage; per-feature review в проекте | Непрерывная проверка пересечений/правдоподобия движений и настоящее человеческое одобрение не подтверждены |
| 09: минимальный Studio | Picking, source geometry/rig/animation edits, parts/socket CRUD, guarded split/merge, история, diff/conflicts, round-trip и закреплённые режимы | Split/merge поддерживает только доказуемо совместимые transforms и непересекающиеся группы; независимая приёмка ассетов остаётся отдельной |
| 09: review / persistence | Открываемый проект сохраняет source, reference по opt-in, alignment, camera/resolution/clip/time, intake/review/evidence/journal | Transient undo/redo stack не сериализуется; autosave допускается позже и не является blocker MVP |
| 02 P1–P2, 09, 10: animation authoring | Source CRUD clips/tracks/keys/events, duration/loop/retarget/interpolation, атомарная история, 10 e2e round-trips, реальные poses/attachments и seek без событий | Визуальная правдоподобность новых движений требует отдельной приёмки; IK/blend trees/root motion остаются будущими RFC |
| 10: runtime / rig | Rest/YXZ/иерархия/сокеты, независимость инстансов, pose matrix и playable consumer нового Studio-ассета | Независимая приёмка поз/сходства остаётся; IK/blend tree/root motion — отдельные будущие RFC |
| 11: CLI | validate, inspect, schema export, render, review; JSON/exit semantics, packed-consumer smoke; отдельный pilot CLI | Нет skill doctor/print, pack в общем CLI, устанавливаемого npm binary; первые/последние из них planned/optional, не условие P0 |
| 12: параметры / сцены | Tower ritual presets, seeded baseline, Outliner, picking, placement/snap, copy/remove, history | Только generator ritual-sanctum и максимум четыре экземпляра; нет общего каталога character/building/prop, transform gizmos, multi-select, authoring group/mirror/row и zones |
| 12: проверки генератора | Валидация параметров, ограничения входов, одинаковые старые captures | Полный набор property checks опоры/пересечений/достижимости центра и общая Scene Studio не доказаны текущим срезом |
| 13: сравнение загрузки | 360 испытаний, десять повторов, eager/lazy/predictive, 50/500/5000, реальные shared-рецепты и отдельные unique-marker controls | Не вся матрица SPEC-13: bandwidth/loss/4G, hardware/mobile/integrated GPU, upload-only GPU, culling on/off; initialReady не является page FCP |
| 13: runtime manager | Отдельно протестированы content manifest/cache и resource leases | Нет объединённого asset/zone manager, scheduler FSM/очереди с aging и budget по кадру, публичных preloadZone/pinAsset/evictAsset, wrong-hint stress и consumer integration |
| 13: packing | Lossless gzip/Brotli исходников, provenance/loss sidecar и bounded decode | Не подключено к игровому загрузчику/общему CLI; GLB/meshoptimizer — опциональные отдельные решения |
| 14: безопасность | Strict JSON, ceilings, локальные пути и запрет исполняемых рецептов, injection-negative trials | Сквозной security corpus для всех импортов/экспортов и будущего проекта не завершён; политики в документах не равны протестированному покрытию |
| 15: T0–T4 | Unit/runtime/browser/Studio, три Studio assets, универсальная pose/readability matrix и review-project regressions | Полный compiler fuzz/digest/golden-regression corpus и независимая визуальная приёмка остаются открытыми |
| 15 T5, 22: сравнение авторинга | 12 оригинальных pilot PNG с hashes/правами, планы 72 A/B и 36 C, фиксированный протокол, validators, offline anonymous rating page | Модель не выбрана; feature inventories agent-draft; настоящих прогонов и human ratings — 0; main 40, реальные time/tokens и statistical game-ready comparison не выполнены |
| 16, 17: backlog / work orders | У пунктов есть коммиты, реализации или решения по условным шагам | Эта краткая сетка не покрывает полностью требования остальных документов; локальный DoD не даёт закрыть продукт целиком |
| 18: открытые решения | Часть решений документирована в аудитах/RFC | D-06/08/11/13/14/15 и другие остаются зависимыми от реальных потребителей и измерений; не все требуют добавления функции |
| 19: источники | Внешние ссылки сохранены как исходные ссылки проекта | В этом аудите внешние утверждения/новые версии API не проверялись: проверены локальные файлы, не свежесть всех сайтов |
| 20: harness | Validator/preview/capture adapters, полная quarter-pose matrix и сохраняемый review/correction workflow с source hashes | Полная демонстрация reference-to-game, независимые quality decisions и испытания на физических устройствах остаются открытыми |
| 21: геометрия | Частный tapered-sweep voxelizer и loss-aware single-part lowering на research/e5-geometry | Пять sweep-проб не заменяют 10 неудачных image refs; profile не реализован, нет whole-character dialect/schema/мигратора/Studio и полных fidelity/token/editor-time сравнений |
| 21: прочие кандидаты | Есть направления и ограничения | Symmetry preprocessor и sparse paint не реализованы; это conditional proposals, а не разрешение тайно расширить v1 |
| 23: совместимость / релиз | API snapshots, tarball consumers, legacy fixtures, границы пакетов | Публичная поставка новых функций/совместимость устанавливаемого toolchain и release notes не завершены; версия пакетов 0.1.0, не 0.2 |

## Точные источники ключевых выводов

- `examples/character/src/recipe-store.ts`: allowlist команд содержит pivot,
  parent, socket position, palette и shape edits; clip/key/part/socket structural
  commands в ней отсутствуют.
- `examples/character/src/character-inspector.ts`: numeric geometry/pivot/socket
  inspector; `character-lab.ts`: picking, clip preview и feedback markdown.
- `examples/character/src/reference-review.ts`: явно UI-only bitmap без
  persistence. Это не импорт/экспорт `.review.json` проекта.
- `scripts/ai-native/render.mjs`: neutral-v1, named views и один запрошенный pose;
  silhouette/albedo/game-camera/matrix режимов в команде нет.
- `scripts/ai-native/cli.mjs --help`: реальные четыре команды; не содержит doctor,
  pack или review/correction orchestration.
- `tests/ai-native/cases.json`: четыре reference-кейса. В `.review.json` courier и
  lantern — acceptableStylizedDraft, ray и knight — needsRefinement; человеческое
  approval не получено. В knight `humanReview.request` найден испорченный текст
  `????????? ????? ?? 20%`; correction и геометрия существуют, но текст evidence
  требует восстановления из исходного пользовательского запроса.
- `tests/smoke-character-store.ts`: 100 случайных последовательностей, а не
  corpus из 1000+ случайных valid/invalid recipes. Runtime templates проверяются
  на 100 инстансах; E6 marker-нагрузка не подменяет все rig/lifecycle сценарии.
- Tower `packages/voxel-lab/src/scenes/scene-manifest.ts`: один allowlisted
  ritual-sanctum generator, лимит 4 instances; `scene-outliner.ts` — числовые
  placement-поля и snap, не viewport gizmo.
- `research/e6/README.md`, `content-cache.mjs`, `resource-leases.mjs`: честно
  отдельные эксперименты. Из viewer не следует применение этих новых helpers
  в игре; измерения E6-01 сняты до их добавления.
- `docs/ai-native/geometry-{failure-analysis,spike,dialect-rfc}.md` сами фиксируют
  отсутствие полной независимой image-study и публичной интеграции геометрии.

## Следующие реализации в порядке зависимости

Это рабочая очередь закрытия найденных пробелов, **не новые эпики E7/E8 из SPEC**.
Каждый пункт — отдельная проверяемая работа и коммит без coauthor trailer.

1. **Завершить render/review из 08/20.** Добавить отдельные neutral/silhouette/
   albedo passes, целевой игровой ракурс и readability 64/128 px; общую pose
   matrix всех клипов с montage. DoD: произвольный валидный v1, реальные PNG,
   profile/source hashes, bounded work, старый render не меняется молча.
2. **Собрать review project и correction state из 03/05/09/14/20.** Versioned
   sidecar, intake/features/issues, source-bound review/approval, журнал правок,
   import/export проекта; изменённый hash делает старые approvals устаревшими.
   Оригинальное изображение включается только явно; strict v1 не расширяется.
3. **Подготовить pilot SPEC-22.** Dataset registry с правами/holdout, фиксированные
   протоколы A/B/C и бюджеты, runner/results validator, anonymized review sheets.
   Pilot = 12 refs, main = 40; 20-ref smoke из 06/15 — промежуточное исследование.
   Мнения двух независимых людей нельзя сгенерировать и выдать за human review.
4. **Доделать source animation editor из 02/09/10.** CRUD clips/tracks/keys,
   time/rotation/translation/interpolation/events, атомарная история и round-trip,
   корректный seek без событий; затем структурные part/socket операции с
   сохранением связей и transforms. Split/merge — самостоятельный следующий шаг.
5. **Показать новый ассет в реальном consumer из 02/05/10.** Опциональная demo
   сцена на публичных пакетах, reusable loading/instances/animation/attachment,
   тот же recipe hash после Studio, game-size captures и сквозное видео.
   RTS gameplay сохраняется; существующий Tower regression не заменяет эту демо.
6. **Расширить Scene Studio по 12.** Allowlisted asset types/registry и смешанная
   композиция, viewport gizmos, multi-select и group/mirror/row, zones; source
   transactions/seeded replay и property checks. Перенос генераторов в engine
   только после действительного повторного использования за пределами Tower.
7. **Дальше по данным:** geometry dialect/profile/whole-source migration по 21
   после reference-study; asset/zone manager и budgeted queue по 13 сначала как
   opt-in consumer experiment, затем hardware/network матрица и решение о
   поддерживаемой поставке. Текущий shader/software benchmark не даёт обещать
   улучшение FPS на телефоне.
8. **Сквозная приёмка 07/14/15/23.** Общий adversarial/fuzz corpus, golden assets,
   совместимость старых dialects, tarball/example/consumer gates и release docs.
   Устанавливаемый CLI/doctor — отдельный toolchain deliverable; публикация
   производится отдельным авторизованным действием.

Пункты 1–2 реализованы после аудита; инфраструктура пункта 3 подготовлена, а его
реальные экспериментальные данные и независимые оценки остаются открытыми.
Animation-часть и структурные операции parts/sockets из пункта 4 реализованы;
split/merge также реализован. Пункт 5 закрыт в объёме отдельного playable
consumer Copper Relay; следующий инженерный шаг — пункт 6, Scene Studio.
Пункты 1–3 возвращают
проверку реального качества в основной путь прежде, чем расширять движок новыми
абстракциями. Текущие условные отказы от brush/GLB/IK остаются обоснованными:
большое число документов не превращает каждое их предложение в обязательство MVP.

## Проверки этого аудита

- Проверены HEAD/status, исходники перечисленных путей, manifests и reports.
- SPEC starter реально прошёл CLI validation + compile: 4 parts, 212 voxels,
  600 candidate cells, 596 meshing cells.
- Повторён `npm test`; локальный лог `artifacts/ai-native/spec-audit/tests.log`.
- Ранее завершённые CI/browser/Tower проверки сохраняются как историческое
  доказательство технического среза; в этом аудите не заявляется новый полный
  браузерный, hardware или human-review прогон.
- Изменены только отчёт и документы статуса; pre-existing publishing.md сохранён.
