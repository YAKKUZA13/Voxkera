# Voxkera Stage IV — Memory & Data Movement

В R1–R10 конфигурация `Transfer + affine bounds` прошла игровой A/B, S7 и проверку обычного sandbox с явными параметрами. В семи парах S3 медиана p95 кадра составила 16,25→12,73 мс, парная медиана изменения −22,13%. Требуемое снижение подтверждено для наблюдаемого CPU транспорта. [Результаты R11–R13](#r11r13--аллокации-и-резидентность).

## Контроль и кандидаты

Исходный контроль движка — `633023f` из `release/0.3.0`. Игровой контроль — `f86fc5a` из `integration/voxkera-stage-iii` с зафиксированными пакетами 0.3.0. В `main` PathOfBydlo `02578eb` файл `benchmark-scalability.mjs` и его arena fixture удалены, поэтому основой игрового сравнения служит Stage III. Native WebGPU стартует с `c8e26e5` и имеет собственные контрольные варианты. [Manifest измерений](manifest.json).

Хост — Windows `10.0.26300`, Core Ultra 9 275HX, RTX 5070 Ti Laptop GPU, драйвер `32.0.15.9191`. Игровой стенд использует Edge `158.0.4370.61`, ANGLE/D3D11 и DPR 1. Контроль собран отдельно. Все шесть исходных tarball совпадают с manifest релизной сборки Voxkera. В игровой сборке с R5 перестроен `@voxkera/voxel-babylon`. Стенд, логика боя и настройки качества совпадают по manifest и входным хешам. [Сборка S7](raw/s7-control-build.json), [хеши bundle](raw/s7-control-bundle.json).

| Рабочая ветка | Область | Источники |
|---|---|---|
| `integration/stage-iv` | R1, R5, игровой A/B, S7, S8 | [Игровой патч](game-audit.patch), [границы packed batch](../../packages/voxel-babylon/src/packed-character-batch.ts). |
| `research/stage-iv-transport` | R2, поколение dirty pages R6 | [Транспорт и Worker](../../../stage-iv-transport-game/apps/web/src/snapshot-transport.ts). |
| `research/stage-iv-game-combined` | A/B транспорта с отметками принятого тика | [Патч R1/R2/R5](game-combined.patch). |
| `research/stage-iv-dirty-pages` | R6 CPU→GPU | [Политика диапазонов](../../../stage-iv-transport-engine/packages/voxel-babylon/src/packed-matrix-upload.ts). |
| `research/stage-iv-native` | R4, R7, R8 | [Native-кандидаты и прогоны](../../../stage-iv-native/research/stage-iv). |
| `research/stage-iv-memory` | R3, R9, R10 | [Эксперименты памяти](../../../stage-iv-memory/research/stage-iv/memory). |

## Сводка исследований

| R | Решение | Главное сравнение и критерий | Доказательства |
|---|---|---|---|
| R1 | `ADOPTED`, диагностика | 94,67–94,73% наблюдаемого WebGL buffer upload объяснено. Калибровка S3 +1,85% frame p95 в 3 парах. Владелец и lifetime указаны для пяти маршрутов. | [Карта](memory-map.md), [аудит](raw/r1-overhead.json), [профиль](raw/r1-profile.json). |
| R2 | `CONDITIONAL`, Transfer в sandbox opt-in. SAB в эксперименте | Для 1 000 записей, 100% dirty, наблюдаемый синхронный транспорт 0,726→0,170/0,175 мс, 3/3 в обоих режимах. S3 фиксированный input p95 +2,35% / +1,15%. | [S6](raw/r2-s6.json), [S2/S3](raw/r2-s2-s3.json), [фиксированный Transfer](raw/r2-transfer-input-fixed.json). |
| R3 | `PROTOTYPE` | 5 521/11 648→0 B/операцию на UTF‑8 шве, 7/7. CPU готовности выиграл 6/7. | [Семь пар](raw/staging-confirmed.json), [lifetime и process probe](raw/staging-profile.json). |
| R4 | `PROTOTYPE` | 448 000→32 000 B/кадр pose upload, −92,86%, 7/7. Setup +22,87% по медиане пар. | [Native Owl](raw/r4-pose.json). |
| R5 | `CONDITIONAL`, affine в sandbox opt-in | 0,03584→0,00536 мс на bounds update, −85,06%, 3/3. S4 CPU scene p50 быстрее в обеих камерах в 7/7. | [S3](raw/r5-profile-paired.json), [S4](raw/r5-owl/run-A6lcZ8/summary.json). |
| R6 | `CONDITIONAL` для кластерного S4 | 347 200→55 104 B/кадр при 10% dirty, −84,13% и 3/3. Upload calls 14→56. Игровой режим использует span. | [WebGL](raw/r6-owl/run-0yoXAf/summary.json), [NullEngine](raw/r6-null-engine.json). |
| R7 | `PROTOTYPE` | GPU geometry Owl 25 056→15 312 B, −38,89%. CPU+GPU −19,44%. Полный fixed GPU reserve terrain выигрывает у expanded на checkerboard16. | [Owl](raw/r4-pose.json), [S5](raw/r7-r8-terrain.json). |
| R8 | `PROTOTYPE` | Fixed→adaptive reserve solid16/mixed16 319 384→77 392 B, −75,77%, 7/7. На solid16 paired submit+fence +30%. | [S5](raw/r7-r8-terrain.json), [lifecycle](raw/r8-resident-lifecycle.json). |
| R9 | `REJECTED` | S3 sparse 65 536→17 280 B, −73,63%, 3/3. Правка p95 +106,52%, halo p95 +378,23%. | [R9 пары](raw/r9-trials.json). |
| R10 | `PROTOTYPE` | Мир 10 000: пик 848 464→27 456 B, −96,76%, 3/3. Холодный переход +0,19 мс в NullEngine. | [R10 пары и eviction](raw/residency.json). |
| R11 | `CONDITIONAL`, sandbox opt-in | S3 allocation rate к Stage III −46,10% / −43,70% / −37,69%. Все выбранные стеки снизились более чем на 50%. | [Парные метрики](raw/r11-summary.json), [удерживаемая память](raw/r11-retention.json). |
| R12 | `CONDITIONAL`, typed architecture в Babylon WebGL | Architecture CPU −44,35%, вклад в учтённую память S3 около −39,4%. Picking, edits и WebGL restore проверены. | [Geometry owners и recovery](raw/r12-geometry-owners-heap.json). |
| R13 | `PROTOTYPE`, paged paving | 19,41 МБ пикового рабочего набора для 200 и 2 000 плиток. Cold teleport +18,37 мс, evicted return +14,00 мс. | [WebGL proof](raw/r13/paving.json), [переходы](raw/r13/r13-summary.json). |

R11 и R12 добавлены отдельным заданием. R13 активирован по замеру paving в R12. R14 и R15 не открывались.

## Архитектура и владение

```mermaid
flowchart LR
  subgraph W[Simulation Worker]
    A[Авторитетный мир и фиксированный clock]
    J[Очередь событий и topology]
    S[Проекция текущего снимка]
    A --> J
    A --> S
  end
  subgraph M[Главный поток]
    L[Доставка, decode и apply]
    P[Packed poses, cohorts, CPU picking и sockets]
    B[Матрицы и bounds]
    L --> P --> B
  end
  S -->|structured clone, Transfer или SAB| L
  J -->|порядок и watermark кандидата R2| L
  L -->|подтверждение и возврат буфера| W
  K[Рецепты и воксельные записи] --> C[Compute и ограниченный scratch]
  C -->|PreparedResourceLease и ревизия| Q[Publication]
  Q --> B
  K -. записи зон .-> Z[Активные зоны и prefetch]
  Q -. прототип R10 .-> E[Резидентный кеш и leases]
  Z -. выбор ресурсов .-> E
  E -. активные batches props .-> B
  B -->|matrix or geometry upload| G[WebGL buffers]
  N[Native immutable geometry, риги и клипы] --> H[Native hierarchy, culling и indirect]
  S -. параметры позы вертикального среза .-> H
  Q -. terrain с ограниченной ёмкостью .-> H
```

Стрелки Native показывают отдельные стенды на Owl и terrain. Авторитетные тики, навигация, события и порядок принятия команд принадлежат симуляции. Версии страниц относятся к состоянию, которое уже применил потребитель. Сравнение диапазонов GPU отдельно работает с CPU shadow матричного буфера. В R10 живая lease удерживает batch props, а активность симуляции определяется записью мира. [Карта доменов и владения](memory-map.md).

## Форматы и границы измерений

- **R2** использует заголовок 56 B и 80 B на массовую запись в `Float64Array`. A остаётся object clone. B передаёт `ArrayBuffer` и возвращает владение после decode. C использует три слота в SAB и атомарно переводит их между `FREE`, `WRITING`, `PUBLISHED` и `READING`. У B и C общий layout, версия roster, поколения страниц и watermark событий. Редкие поля и полные записи оставшихся типов идут в sidecar. Пределы прототипа — 8 192 записи снимка и 16 384 ожидающих событий. При превышении очереди презентация получает явный сигнал перезапуска, а clock симуляции продолжает работу. Structured-clone CPU скрыт в браузере.
- **R3** повторно использует до 16 КиБ UTF‑8 scratch на lane и домен. SAB вход всё ещё копируется в обычный буфер перед `TextDecoder`. Рост ёмкости проверяется в бюджете Compute, а подготовленный выход удерживает `PreparedResourceLease` до конца публикации.
- **R4** сравнивает постоянные geometry и rigs на одном Native backend. Эталон отправляет производные матрицы, кандидат отправляет 32 B на корень и вычисляет иерархию из resident clip. Babylon Owl измеряется как самостоятельная продуктовая точка.
- **R5** получает те же пределы AABB из экстремумов трёх координат. Источник границ и picking инициализирует Babylon. Экземпляры с другим положением, масштабом или позой учитываются при каждом обновлении их bounds.
- **R6** отслеживает версии 16-строчных страниц транспорта и отдельно сравнивает GPU uploads в страницах по 1, 4 и 16 матриц. GPU policy сравнивает байты и число вызовов с одним диапазоном от первой изменённой строки до последней. При большой доле изменений используется один диапазон.
- **R7/R8** разделяют format bytes, live output и reserve. Консервативная ёмкость GPU greedy учитывает halo, общий scratch и переходы класса. При переполнении остаётся доступен результат прежней версии.
- **R9** считает байты материала чанка и измеряет lookup, правку, сборку halo и meshing. **R10** учитывает постоянные записи мира и дорогое резидентное представление отдельно. Зоны используют общий шаблон геометрии, а lease определяет срок владения буферами.

Δ в парных сводках соответствует медиане процентов по блокам. Очереди, байты API и process memory приводятся отдельно. Время доставки сообщения включает ожидание обработчика, а `input-to-submit` заканчивается вызовом рендера в браузере. `null` обозначает недоступное измерение.

## R1. Память и трафик игрового контроля

Калибровка с датчиками R1 дала парную медиану изменения p95 **+3,63% на S1** и **+1,85% на S3**, по три блока. Чистые игровые прогоны используют отключённые probes. В трёх S3 **94,67–94,73%** байтов наблюдаемого WebGL buffer upload атрибутированы к матрицам packed batch и правкам terrain. Счётчик хранит метаданные WebGL buffers в `WeakMap`. Исходная серия с сильными ссылками сохранена для сравнения. [Сырые окна](raw/r1-overhead.json), [парная калибровка](raw/r1-overhead-paired.json), [исходная серия](raw/r1-initial/r1-overhead.json).

| Наблюдение | S3, блок 2 | Источник |
|---|---:|---|
| WebGL buffer upload за 10,001 с | 259 007 624 B | `bufferData` и `bufferSubData` |
| Матрицы packed batch | 195 510 080 B | `PackedCharacterBatch.stats`, разность за окно |
| Геометрия правок terrain | 49 826 560 B | Разность GL счётчика во время `editPatches` |
| Другие WebGL buffers | 13 670 984 B | Остаток наблюдаемого upload |
| GL logical buffer capacity перед выгрузкой / пик | 58 337 444 / 58 506 712 B | Связь buffer binding с `bufferData` |
| Packed pose SoA / CPU shadow матриц | 2 177 024 / 2 883 584 B | Разные backing stores движка |
| Выделенные geometry backing stores | 3 525 760 B | Уникальные typed backings. Эта величина включает CPU shadow матриц |
| Элементы числовых массивов геометрии, всего | 14 652 598 | `Geometry` CPU sources. V8 определяет их размер в памяти |
| Создание объектных снимков | 600 снимков, 108,05 мс | Таймер внутри `Simulation.step` |
| Отправка публикаций Worker | 1 102 сообщения, 917,90 мс | Суммарное время вызова `postMessage` в Worker |
| Доставка p95 / p99 | 12,41 / 17,33 мс | `postMessage` до начала обработчика на главном потоке |
| Возраст снимка до submit p95 / p99 | 26,59 / 35,24 мс | 1,60 / 2,11 эквивалента тика |

Пять крупнейших наблюдаемых typed backing stores в блоке — две записи `prefab:crypt-rubble:clone` на 480 000 и 160 000 B и матрицы `hips`, `spine`, `head` на 32 768 B каждая. Калибровочный зонд всё ещё наблюдает 3 523 584 B без явного GL `deleteBuffer` после выгрузки. В эту величину входит ёмкость thin-instance буферов по их размеру. Для отчёта это остаток счётчика API. Состояние физической VRAM и освобождение через GC контекста недоступны. [Инвентаризация](memory-map.md), [данные блока](raw/r1-overhead.json).

В отдельном S3 с принудительным GC на 5/10/15/20/25-й секундах основной V8 heap после GC составил 219,91 / 221,12 / 219,00 / 219,73 / 222,07 МБ. Три проверки после выгрузки дали **58,65 МБ** каждая и 4,81 МБ backing storage по CDP. При повторной загрузке и выгрузке счётчики мешей, материалов и экземпляров снова дошли до нуля. Остаток GL-счётчика после каждой выгрузки в этом endurance fixture совпал до байта и составил 2 081 792 B. [GC и reload](raw/r1-profile.json).

Отдельный 10‑секундный CPU-профиль с выключенными GL probes и forced GC выделил обработчик Worker (1 082 мс собственного времени), `thinInstanceRefreshBoundingInfo` (927 мс), `toString` (702 мс), категорию `(program)` (506 мс) и минифицированную функцию `E` (505 мс). Пять крупнейших allocation samples по точкам вызова в этом профиле — обработчик Worker, `toString`, `advance`, другой `toString` и другой `advance`, с оценками 781 / 526 / 382 / 280 / 141 МБ за окно. Это накопленные выборочные оценки профилировщика. Метки даны по выдаче V8 с позициями в bundle. [Ранжирование CDP](raw/r1-profile-summary.json), [измерительный прогон](raw/r1-attribution.json).

18 исходных CPU/heap профилей сохранены в gzip. Декомпрессия каждого архива сверена по SHA‑256 с исходным файлом. [CPU-профиль S3](raw/r1-attribution.json.0.0.candidate.cpuprofile.gz), [allocation sample S3](raw/r1-attribution.json.0.0.candidate.heapprofile.gz), [индекс файлов](manifest.json).

## Native WebGPU. R4, R7 и R8

На 1 000 движущихся Studio Owl с клипом `flap` R4 прошёл семь пар. Pose upload уменьшился с **448 000 до 32 000 B/кадр**, bounds upload — с 224 000 до 0 B/кадр, весь измеренный upload — с 672 208 до 32 208 B/кадр. CPU submit p95 снизился с 1,30 до 0,20 мс по медиане p95 блоков, 7/7 выигрышей. Submit с ожиданием fence снизился с 4,515 до 3,900 мс, парная медиана −18,12%, 7/7. Отдельная серия GPU timestamps даёт медианы рендера 0,07885 / 0,07944 мс и 0,00346 мс на dispatch анимации. Штатный readback равен нулю. Дополнительная GPU-ёмкость составляет 32 592 B. CPU pose backing на 592 000 B сохранён для поддерживаемых контрактов и fallback. [Сырые данные Native Owl](raw/r4-pose.json).

Видимые строки Native совпали. Максимальная ошибка матриц — `7,63 × 10⁻⁶` при допуске `4 × 10⁻⁵`. На пяти проверочных кадрах отличались 0, 0, 0, 6 и 2 пикселя из 921 600. Восстановление после имитации потери устройства перешло на Babylon. Медиана парного изменения setup выросла на 22,87%, а игровой S2/S3, сокеты и picking для GPU-позы ещё не имеют сопоставимой проверки. Поэтому R4 остаётся прототипом. [Корректность, fallback и профили R4](raw/r4-pose.json).

R7 для Owl сохранил точный растр. `float16x4` и `uint16` уменьшили GPU geometry с 25 056 до 15 312 B, при равном CPU geometry backing 25 056 B. Измеренный итог CPU+GPU уменьшился с 50 112 до 40 368 B, на 19,44%. Индексный буфер сократился ровно вдвое. На terrain существующий `8 B/quad` format выигрывает по полезным байтам всех четырёх вариантов. Полный фиксированный GPU резерв против готовых vertex/index buffers выигрывает только на checkerboard16, на 89,52%, 7/7. [Пары по terrain](raw/r7-r8-terrain.json), [форматы Owl](raw/r4-pose.json).

| S5, после правки шва | Expanded → quad, полезные байты | Fixed → adaptive, весь резерв GPU | Δ резерва R8 | R8 submit + fence, парная Δ и выигрыши |
|---|---:|---:|---:|---:|
| solid16 | 2 480 → 160 B | 319 384 → 77 392 B | −75,77%, 7/7 | +30,00%, 2/7 |
| mixed16 | 134 788 → 8 696 B | 319 384 → 77 392 B | −75,77%, 7/7 | 0,00%, 3/7 |
| checkerboard16 | 3 046 680 → 196 560 B | 319 384 → 253 520 B | −20,62%, 7/7 | +5,13%, 1/7 |
| mixed32 | 1 259 096 → 81 232 B | 2 489 368 → 603 088 B | −75,77%, 7/7 | 0,00%, 3/7 |

Швы, AO, материалы, winding и растр совпали в S5. Adaptive использует общий scratch и сохраняет старую валидную генерацию при переполнении. Lifecycle проверил рост, сжатие, отказ от устаревшей версии, завершение retire с нулевым остатком и fallback на WebGL2. Пик выделенных байтов в этом отдельном lifecycle — 157 264 B. `submit + fence` включает ожидание, GPU timestamps для S5 отсутствуют. Из-за регрессии solid16 и отсутствия S3 массовых правок на Native режим `adaptiveTerrain` остаётся прототипом. [S5 и пары](raw/r7-r8-terrain.json), [lifecycle и device loss](raw/r8-resident-lifecycle.json).

## R3, R9 и R10. Аллокации, storage и residency

| Исследование | Контроль → кандидат | Парный эффект | Ограничение для решения |
|---|---:|---|---|
| R3 UTF‑8 staging из ArrayBuffer | 5 521 → 0 B/операцию | −100%, 3/3 после прогрева | 16 384 B scratch на использованный домен и lane. |
| R3 UTF‑8 staging из SAB | 11 648 → 0 B/операцию | −100%, 3/3 после прогрева | Копирование из SAB остаётся. |
| R9 S3 terrain patch, исходный payload | 65 536 → 17 280 B | −73,63%, 3/3 | p95 edit +106,52% и p95 halo +378,23% по медиане пар. |
| R9 после серии edits | 65 536 → 23 312 B | −64,43%, 3/3 | Контрольные хеши storage, world, halo и mesh совпали. |
| R10 пик матриц + логическая geometry, мир 1 000 | 86 704 → 27 456 B | −68,33%, 3/3 | Babylon NullEngine, 100 активных props. |
| R10 пик матриц + логическая geometry, мир 10 000 | 848 464 → 27 456 B | −96,76%, 3/3 | Babylon NullEngine, 100 активных props. |

R3 scoped allocations во время измерения составили 8,30 / 21,44 МБ/с в контролях ArrayBuffer/SAB, кандидат после прогрева выделял 0 B/с на этом шве. В отдельной профилировочной паре счётчик GC изменился с 3 до 1, суммарная длительность — с 2,20 до 1,46 мс. Пик heap процесса одновременно вырос с 29,12 до 39,28 МБ, а ArrayBuffers после GC — на 16 384 B. Проверки через Worker подтвердили одинаковый выход, освобождение lease и очистку рабочего домена после отмены. Вывод ограничен UTF‑8 буфером. [R3 сырые пары](raw/staging.json), [GC и process memory](raw/staging-profile.json).

Подтверждение R3 во всех семи блоках воспроизвело 5 521→0 B/операцию для ArrayBuffer и 11 648→0 B для SAB. По 27 операциям на блок медиана p95 подготовки составила 0,692→0,583 мс на ArrayBuffer и 0,593→0,559 мс на SAB. Парные Δ −17,23% и −3,76%, выигрыш 6/7 в обоих режимах. У ArrayBuffer один блок дал +53,87%, у SAB один дал +20,83%. Это Node-пары на пути runtime model. Игровая аллокация процесса S3 остаётся вне подтверждённого эффекта. [Семь пар R3](raw/staging-confirmed.json).

R9 использует версию 1, uniform и sparse режимы для чанков 16³/32³. Sparse хранит local `uint16` index и material `uint8` при заполнении до 12,5%. Правка разворачивает chunk в dense, а повторная упаковка допускается после трёх тихих окон. Сериализация исходного sparse payload заняла 17 312 B. Проверены отрицательные координаты, точное состояние и обе стороны шва. В S5 sparse32 p95 полного пути halo+mesh вырос на 54,46% по медиане пар, 0/3 выигрышей. Затраты прямого codec edit даже без всей работы контрольного terrain превышают guardrail. Формат сохранён как отрицательный эксперимент. [R9 данные по плотности, правкам и швам](raw/r9-trials.json), [парная сводка](raw/memory-paired-summary.json).

R10 удержал матрицы в 19 200 B на оба размера мира, контроль — 64 000 и 640 000 B. Кеш на 215 808 B ограничен тремя записями и двумя готовящимися запросами. Живые leases защищают активную и предзагружаемую зоны. Хеши активных позиций и матриц совпали, после выгрузки учтённые байты batches обнулились. По медиане пар холодный переход прибавил 0,30 мс для 1 000 записей и 0,19 мс для 10 000. Готовность первой зоны ускорилась с 3,07 до 0,55 мс и с 19,07 до 0,49 мс соответственно. Эти задержки измерены в адаптере настоящего `crypt-rubble` на NullEngine. Для `PROTOTYPE` отсутствуют игровые замеры кадра, ввода и авторитетных событий при переходе между зонами. [R10 raw и lifecycle](raw/residency.json), [парные блоки](raw/memory-paired-summary.json).

## R5. Границы packed batch

В S3 отдельный профиль показал **0,03584 → 0,00536 мс на обновление bounds**, медиана парной Δ **−85,06%**, 3/3 выигрышей. Полные проходы Babylon по углам снизились с 34 522–35 249 до 68 на прогон. Эти 68 вызовов инициализируют исходный bounding box. В чистом скрининге p95 S1/S2/S3 составили 4,50→4,44 / 9,47→9,13 / 14,37→12,61 мс с выигрышем в 3/3 пар по каждому сценарию. [Профиль](raw/r5-profile-paired.json), [чистый скрининг](raw/r5-screen-paired.json).

В S4 на 1 000 движущихся Owl медиана времени bounds за кадр снизилась с 0,50 до 0,10 мс в обоих ракурсах. CPU scene p50 выиграл в 7/7 блоков, медиана парной экономии 15,79% в открытом ракурсе и 18,18% у границы frustum. `drawCalls` остались 26, `submittedIndices` — 2 088 000 и recurring matrix upload — 448 000 B/кадр. Контроль видимых экземпляров, лучевого picking, WebGL2 matrix readback и растра выдержал допуски стенда. Измеренный GPU p95 вырос на 10,41% и 10,26% по медианам пар, примерно на 0,24 и 0,22 мс по сводным p95. p95 полного интервала кадра не вырос. R5 не даёт экономии matrix upload, а измеренный GPU tail ограничивает перенос выводов с этого стенда. [Блоки, GL и хеши кадров S4](raw/r5-owl/run-A6lcZ8/summary.json), [проверки](raw/r5-owl/run-A6lcZ8/correctness.json).

Проверка ввода с одинаковым настенным интервалом 200 мс обнаружила рост p95 S2 с 112,71 до 156,71 мс. По фазам наибольшая разница пришлась на ожидание изменения позиции после тика, 93,36→135,90 мс p95. Из 130 запросов только шесть совпали и по ID пробы, и по принятому тику. Этот прогон сохранён как разведочный. Для приёмки применяется расписание команд на фиксированных тиках. [Сырые фазы первой проверки](raw/game-input.json).

| Изолированный R5, фиксированные тики | Совпавшие наблюдения | Input p95, контроль → кандидат | Δ |
|---|---:|---:|---:|
| S1 | 125 | 248,77 → 253,36 мс | +4,59 мс (+1,84%) |
| S2 | 162, два окна | 287,08 → 285,85 мс | −1,22 мс (−0,43%) |
| S3 | 130 | 233,73 → 236,71 мс | +2,98 мс (+1,28%) |

Во всех окнах совпали целевые и исполненные тики. Для S2 второе окно довело число наблюдений выше 100. Увеличение, замеченное в разведочном S2, не воспроизвелось с фиксированным принятым вводом. [Основная серия](raw/game-input-fixed.json), [второе окно S2](raw/game-input-fixed-confirm.json).

## Replay и S8

Девять реплеев трёх подземелий на seed 7, 417 и 1348 совпали по итоговым SHA‑256 последовательностей хешей тиков и событий. `f86fc5a` и игровая копия с пакетом R5 использовали одинаковый combat identity. [Контроль](raw/replay-control.json), [кандидат](raw/replay-candidate.json).

Проверки `npm run check:boundaries`, `npm run check:api` и `npm test` прошли. Тестовый runner выполнил 41 smoke-файл. В интегрированном экспериментальном checkout PathOfBydlo прошли typecheck, проверка границ и 11 тестов протокола и simulation Worker.

Браузерный S8 прошёл 20 штатных циклов с 25 актёрами, из них 24 packed. Штатный pick вернул `mob_0001`. Проверены сокет, удаление связанного ресурса, движение, анимация и независимая установка из tarball. Все проверяемые счётчики ресурсов после каждой выгрузки вернулись к исходному нулю, количество движков — к контрольному уровню. Этот тест работает на программном WebGL. [Отчёт S8](raw/s8-browser.json), [кадр](raw/s8-browser.png).

Штатные сценарии H25 и H32 на Native ветке прошли проверки прежних motion, visibility/LOD, indirect draw, raster, seam, AO, overflow и fallback. Полная браузерная матрица H23/H27 в Stage IV не запускалась. [H25](raw/h25-native-regression.json), [H32](raw/h32-native-regression.json).

## Совместный кандидат R2/R5

Проверяемый режим PathOfBydlo — `bounds=affine,snapshotTransport=transfer`. Контроль использует Babylon с `bounds=corners,snapshotTransport=clone`. S1 и S2 используют 1 000 props, 720p и полную анимацию. S3 использует 10 000 props, 1440p, частичную анимацию, 25% ближней области и массовые правки terrain. Тени включены. Контроль собран отдельно из той же версии fixture и с исходным пакетом Voxkera 0.3.0.

| Сценарий | Совпавшие команды с наблюдаемым submit | Input p95, контроль → кандидат | Δ p95 | Возраст snapshot к submit p95 |
|---|---:|---:|---:|---:|
| S1 | 125 | 248,60 → 253,46 мс | +4,85 мс (+1,95%) | 12,82 → 11,89 мс |
| S2 | 163, два окна | 286,68 → 286,75 мс | +0,07 мс (+0,03%) | 26,21 → 22,94 мс |
| S3 | 130 | 228,86 → 239,26 мс | +10,41 мс (+4,55%) | 32,79 → 28,84 мс |

Каждый режим исполнил полный набор целевых тиков. Пробы без наблюдаемого изменения позиции до следующей команды сохранены в raw с причинами. Все S1–S3 проходят пороги p95 input и snapshot age. [Сырые фазы, ACK и сопоставленные ID](raw/game-input-joint.json), [парная сводка](raw/game-input-joint-paired.json).

Фазы p95 для S3 составили 4,18→4,15 мс на доставку команды, 103,63→102,61 мс на интервал от получения до конца целевого тика, 134,04→134,61 мс до первого наблюдения изменения позиции и 12,10→11,55 мс от наблюдения до submit. Общий p95 вычислен по сквозным пробам. [Распределения по фазам](raw/game-input-joint-paired.json).

| Сценарий | Frame p50 / p95 / p99, мс, контроль → кандидат | Frame p95, парная Δ и выигрыши | CPU / GPU p95, мс, контроль → кандидат | Пиковые draw calls, медиана | Тики за окно, медиана |
|---|---|---:|---|---|---|
| S1 | 4,17 / 5,38 / 6,69 → 4,17 / 5,08 / 6,91 | −1,99%, 5/7 | 4,73 / 2,87 → 4,57 / 3,02 | 773 → 773 | 600 → 600 |
| S2 | 7,48 / 11,45 / 13,54 → 6,92 / 10,53 / 12,78 | −4,30%, 7/7 | 9,88 / 4,68 → 9,54 / 4,77 | 1 128 → 1 130 | 600 → 600 |
| S3 | 9,39 / 16,25 / 23,77 → 6,60 / 12,73 / 19,86 | −22,13%, 7/7 | 12,58 / 5,08 → 10,70 / 4,54 | 1 213 → 1 213 | 600 → 600 |

В серии из 42 чистых окон медианы по каждому сценарию прошли пороги frame p95/p99. Прежние цели p95 8,33/16,67/33,33 мс также достигнуты. По медианам блоков первый кадр S1/S2/S3 составил 562,51→556,80 / 582,31→568,13 / 631,75→647,14 мс. Хеш боевого сценария совпадает по каждой сцене. В каждом окне Transfer счётчик принятых надёжных событий совпал с числом событий, переданных рендереру. [42 сырых окна](raw/game-s1-s3.json), [пары и разброс](raw/game-s1-s3-paired.json).

| S3, отдельные диагностические блоки | Контроль → кандидат | Парная Δ и выигрыши | Источник |
|---|---:|---:|---|
| Наблюдаемые синхронные фазы транспорта | 81,36 → 44,98 мс/с | −44,70%, 3/3 | Сумма за окно, encode + enqueue + decode. Скрытый CPU доставки вне счётчика. |
| Allocation rate основного JS isolate | 453,53 → 524,57 МБ/с | +9,60%, 0/3 | CDP allocation sampling с одинаковыми настройками. |
| Аллокации основного JS isolate на кадр | 4,82 → 4,25 МБ/кадр | Уменьшение во всех 3 парах | Та же выборочная оценка, делённая на число кадров. |
| WebGL buffer upload rate | 23,60 → 27,26 МБ/с | +13,52%, 0/3 | Явные вызовы GL. |
| WebGL buffer upload на кадр | 255,21 → 215,65 кБ/кадр | Уменьшение во всех 3 парах | Те же байты, делённые на число кадров. |
| WebGL logical capacity, перед выгрузкой | 58 357 620 → 58 354 116 B | +0,02%, 1/3 | Логическая ёмкость GPU buffers по API. |
| WebGL logical peak | 58 534 528 → 58 538 304 B | +0,006%, 0/3 | Максимум ёмкости в окне. |
| Пул бинарного транспорта | недоступно → 657 576 B | нет сравнимой ёмкости clone | Backings пула и writer typed state. |

Цель Stage IV по двум из трёх метрик не достигнута в измеренных доменах. Снижение CPU транспорта превышает 25%. Выборочная скорость аллокаций V8 в секунду выросла, а экономия engine-owned capacity на 25% не подтверждена. Снижение на кадр наблюдалось при большем количестве кадров в тех же по длительности окнах. CPU-позы сохранили 2 177 024 B, матричные CPU shadows — 2 883 584 B ёмкости. Удерживаемая память Worker, Wasm committed pages для игрового сценария и физическая VRAM недоступны. [Сырые данные S3](raw/game-s3-audit.json), [парные наблюдения](raw/game-s3-audit-paired.json).

Общий A/B включает binary layout и Transfer из R2 и новое вычисление bounds из R5. Изолированные пары R2 показывают стоимость транспорта, а R5 показывает время bounds update при прежних матрицах и draw calls. Экономия UTF‑8 scratch, страницы GPU, Native pose/geometry/arena и residency приведены по собственным знаменателям. Эти проценты не входят в общий расчёт S3.

## S7. Два 30‑минутных прогона и выгрузка

| Метрика | Stage III, clone/corners | Stage IV, Transfer/affine |
|---|---:|---:|
| Измеренное окно | 1 800,005 с | 1 800,006 с |
| Авторитетные тики / пропуски | 108 001 / 0 | 108 000 / 0 |
| Frame p50 / p95 / p99 | 8,74 / 16,21 / 22,79 мс | 5,57 / 10,83 / 17,09 мс |
| CPU render p95 / GPU p95 | 12,67 / 4,19 мс | 9,63 / 3,32 мс |
| Tick p95 / p99 | 5,26 / 6,98 мс | 5,04 / 6,58 мс |
| Кадры в выборке / пиковые draw calls | 187 037 / 1 018 | 288 762 / 1 039 |
| Полученные / применённые надёжные события, включая прогрев | недоступно | 471 148 / 471 148 |
| Диапазон наблюдаемого JS heap | 239,33–1 162,72 МБ | 241,80–1 169,72 МБ |
| V8 heap сразу после выгрузки, без forced GC | 956,94 МБ | 802,05 МБ |
| Меши / материалы / живые экземпляры после выгрузки | 0 / 0 / 0 | 0 / 0 / 0 |

Оба прогона завершили полное окно боем без преждевременного `outcome`. Хеш сценария совпал, `db24f8352dcba978`. Сравнимый p95 кадра снизился на 33,22%, p99 — на 24,99%. Пик наблюдаемого JS heap у кандидата вырос на 7,00 МБ. Значение сразу после выгрузки зависит от GC. Это результат одного длительного окна на вариант. Пробы ввода для приёмки взяты из отдельного фиксированного теста. [Контроль](raw/s7-control.json), [кандидат](raw/s7-candidate.json), [сводка S7](raw/s7-summary.json).

После soak production-сборка прошла браузерный UI smoke с opt-in на обычном маршруте sandbox. Тест подтвердил запрос `transfer` к настоящему Worker, возврат владения буфером, видимый бой, клавиатуру, изменение маны при касте, паузу и touch HUD. Два режима R2/R5 включаются независимо. Платформенная приёмка ограничена Windows/Edge. Замеры Firefox, WebKit и физического мобильного GPU — `NOT_RUN`. [UI smoke](raw/sandbox-stage-iv-ui.json), [кадр sandbox](raw/sandbox-stage-iv-ui.png).

## R2 и R6. Снимки Worker и частичные загрузки

В S6 наблюдаемые синхронные фазы составлены по одному образцу с измерениями обеих сторон. В каждой ячейке Transfer и SAB выиграли 3/3 пар у clone. Физические копии движка structured clone и объём его sidecar недоступны. [S6 raw с фазами и парами](raw/r2-s6.json).

| S6 | Clone / Transfer / SAB, мс на публикацию | Парная Δ Transfer / SAB |
|---|---:|---:|
| 100 записей, 1% dirty | 0,064 / 0,035 / 0,028 | −45,66% / −56,65% |
| 100 записей, 100% dirty | 0,066 / 0,026 / 0,027 | −60,22% / −58,71% |
| 1 000 записей, 1% dirty | 0,736 / 0,198 / 0,198 | −76,09% / −72,51% |
| 1 000 записей, 100% dirty | 0,726 / 0,170 / 0,175 | −77,03% / −75,78% |
| 5 000 записей, 1% dirty | 4,156 / 0,793 / 0,772 | −80,56% / −81,41% |
| 5 000 записей, 100% dirty | 4,187 / 0,792 / 0,807 | −81,08% / −81,02% |

| Браузер S2/S3 | Clone | Transfer | SAB |
|---|---:|---:|---:|
| S2 frame p95 | 9,665 мс | 9,620 мс | 9,435 мс |
| S3 frame p50 / p95 / p99 | 8,555 / 14,645 / 21,585 мс | 7,005 / 12,640 / 19,665 мс | 6,860 / 12,375 / 19,335 мс |
| S3 возраст к apply p95 | 22,105 мс | 19,850 мс | 20,290 мс |
| S3 enqueue p50 | 0,835 мс | 0,100 мс | 0,095 мс |
| S3 hot binary / retained capacity | недоступно | 80 308 B / 657 576 B | 80 308 B / 657 588 B |
| S3 переданный backing / логические обращения | недоступно | 164 408 B на передачу, затем возврат владения | 80 308 B записи и 80 308 B чтения |
| S3 короткая проба input, медиана максимума из пяти | 66,14 мс | 135,70 мс | 116,71 мс |

В браузерном S3 p95 кадра выиграл в 3/3 пар в обоих compact режимах. Во всех 18 окнах выполнены 600 тиков. Признаков исчерпания слотов в штатной подаче не было, хеш сценария совпал в каждой паре. Тесты проверили точный replay Ash Courtyard, подтверждения событий, защиту после пропуска state, смену epoch и явный отказ при переполнении очереди. Небольшая выборка ввода в скрининге дала неблагоприятный сигнал для обоих вариантов. [Результаты браузерного скрининга](raw/r2-s2-s3.json), [тест Worker](../../../stage-iv-transport-game/tests/integration/simulation-worker-transport.test.ts).

Фиксированная серия задаёт 130 целевых тиков `200, 212, …, 1748` на окно. Playwright подаёт доверенное нажатие с упреждением в шесть тиков. Метрика `input-to-submit` включает это упреждение. По каждому ID записаны получение команды Worker, исполнение, наблюдение позиции и `render()` submit. В выборку сравнений попадают одинаковые ID и исполненные тики. [Патч протокола](game-combined.patch).

| S3, изолированный R2 | Совпавшие наблюдения | Input p95, контроль → кандидат | Абсолютная Δ | Возраст snapshot к submit p95 |
|---|---:|---:|---:|---:|
| Transfer | 260 | 240,84 → 246,49 мс | +5,65 мс (+2,35%) | 31,21 → 29,57 мс |
| SAB | 259 | 243,06 → 245,85 мс | +2,79 мс (+1,15%) | 31,50 → 30,42 мс |

В обеих сериях расписание принятых команд совпало полностью. Оба режима уложились в 10% по latency и snapshot age. В совместный игровой кандидат выбран Transfer: на этом хосте он даёт сопоставимый выигрыш и использует обычную передачу владения ArrayBuffer. SAB остаётся отдельным экспериментом. [Transfer latency](raw/r2-transfer-input-fixed.json), [SAB latency](raw/r2-shared-input-fixed.json).

| R6 WebGL, 1 000 Owl | Текущий span | 1 строка | 4 строки | 16 строк |
|---|---:|---:|---:|---:|
| 10% dirty кластерами, B/кадр | 347 200 | 44 800 | 55 104 | 89 152 |
| 10% dirty кластерами, upload calls/кадр | 14 | 56 | 56 | 56 |
| 10% dirty равномерно, B/кадр | 439 936 | 439 936 | 439 936 | 439 936 |
| 100% dirty, B/кадр | 448 000 | 448 000 | 448 000 | 448 000 |

Размер 4 строки снизил upload на 84,13% в 3/3 парах для 10% dirty кластерами, с p95 кадра 12,4→12,5 мс. При 100% dirty p95 изменился с 13,2 до 13,7 мс, парная медиана +3,70%, и использовался один update на часть. Страницы по одной строке дали +5,30% p95 при 100% dirty. При 16 строках кластерный GPU p99 вырос с 3,153 до 4,830 мс в объединённой выборке. Во всех 60 correctness-кадрах содержимое 7 000 WebGL-матриц, кадры и picking совпали с эталоном в заданных допусках. GPU readback использовался только в проверке. В NullEngine дополнительно пройдены 36 проверок и матрица из 0/1/10/25/50/100% dirty. Режим 4 строки подтверждён для кластерного S4. Для игрового S3 оставлен span, где распределение dirty и цена дополнительных вызовов требуют отдельного подтверждения. [R6 WebGL](raw/r6-owl/run-0yoXAf/summary.json), [корректность](raw/r6-owl/run-0yoXAf/correctness.json), [NullEngine](raw/r6-null-engine.json).

## Воспроизведение

Использованы Node 26, npm, Playwright и Edge. Изолированные копии игры создаются от `f86fc5a`. К обеим применяется [игровой патч](game-audit.patch) с помощью `git apply`, затем выполняется `npm ci`. Пакеты кандидата собираются отдельно и проходят штатную проверку целостности при установке.

Для фиксированных проб создаётся дополнительная копия `stage-iv-game-combined` от `f86fc5a` с [общим патчем](game-combined.patch). В ней устанавливаются те же локальные пакеты, что и в копии кандидата. Аргумент `-Combined` задаёт её путь. Оба режима прогона используют один bundle.

Финальную парную серию обслуживают `stage-iv-game-combined-control` с исходными пакетами и `stage-iv-game-combined` с пакетом R5. В обе копии перед сборкой добавляется [проверка полученных и применённых событий](game-reliable-events.patch). Для отдельного аудита после чистой серии в копию кандидата также добавляются [суммарные времена транспорта](game-transport-time.patch).

Параметры обычного локального sandbox подключаются [последним патчем](game-sandbox-stage-iv.patch). Маршрут для opt-in — `/#/play/crypt-of-ashes?mode=sandbox&class=witch&sim=worker&bounds=affine&snapshotTransport=transfer`. При штатном входе в игру используются `clone` и исходные bounds. SAB и Native сохраняются как экспериментальные режимы своих стендов.

```powershell
# Корень Voxkera Stage IV
npm ci
npm run build:pkgs
npm run pack:artifacts
npm --workspace @voxkera/example-character run build

# Игровая копия candidate
node scripts/link-voxkera-artifacts.mjs ../integration-stage-iv/artifacts/packages/manifest.json
npm install --ignore-scripts

# Корень Voxkera Stage IV. -Control и -Candidate можно передать явно.
& research/stage-iv/run-game.ps1 ControlSoak
& research/stage-iv/run-game.ps1 AuditScreen
& research/stage-iv/run-game.ps1 AuditProfile
& research/stage-iv/run-game.ps1 AuditAttribution
& research/stage-iv/run-game.ps1 BoundsScreen
& research/stage-iv/run-game.ps1 BoundsProfile
node scripts/benchmark-character-instances.mjs --bounds --channel=msedge --output=research/stage-iv/raw/r5-owl
& research/stage-iv/run-game.ps1 ControlBuild
& research/stage-iv/run-game.ps1 Confirm
& research/stage-iv/run-game.ps1 Latency
& research/stage-iv/run-game.ps1 FixedBoundsLatency
& research/stage-iv/run-game.ps1 FixedBoundsLatencyConfirm
& research/stage-iv/run-game.ps1 TransferLatency
& research/stage-iv/run-game.ps1 SharedLatency
& research/stage-iv/run-game.ps1 JointLatency -CandidateFlags 'bounds=affine,snapshotTransport=transfer'
& research/stage-iv/run-game.ps1 BrowserSmoke

$flags = 'bounds=affine,snapshotTransport=transfer'
& research/stage-iv/run-game.ps1 CombinedControlBuild
& research/stage-iv/run-game.ps1 ConfirmCombined -CandidateFlags $flags
& research/stage-iv/run-game.ps1 JointAudit -CandidateFlags $flags
& research/stage-iv/run-game.ps1 CandidateSoak -Candidate ../stage-iv-game-combined -CandidateFlags $flags

# Копия PathOfBydlo stage-iv-game-combined, после применения sandbox-патча
$env:BROWSER_CHANNEL = 'msedge'
npm run build
npm run test:ui -- --stage-iv
```

Контрольный soak записан оригинальным скриптом `f86fc5a` до применения аудита. Сценарий и контрольная конфигурация команды `ControlSoak` совпадают. Хеши этого запуска сохранены отдельно. Длительные измерения выполняются последовательно. Диагностические режимы с CDP, forced GC и счётчиками GL включаются отдельными командами.

```powershell
# Корень Voxkera Stage IV, после завершения игрового прогона
& research/stage-iv/run-candidates.ps1 Memory
& research/stage-iv/run-candidates.ps1 MemoryConfirm
& research/stage-iv/run-candidates.ps1 Native
& research/stage-iv/run-candidates.ps1 NativeRegression
& research/stage-iv/run-candidates.ps1 Transport
& research/stage-iv/run-candidates.ps1 MatrixPages
```

## R11–R13 — аллокации и резидентность

```mermaid
flowchart LR
  W[Simulation Worker · authoritative tick] --> T[Transfer snapshot]
  T --> D[Decode · immutable rows]
  D --> F[Renderer · current and previous snapshots]
  F --> A[Animator · render pose]
  A --> B[Babylon · thin instance matrices]
  C[Authored paving recipes] --> P[Frustum · visible leases]
  P --> M[MasonryBatch · transient build arrays]
  M --> S[Babylon Geometry · CPU recovery sources]
  S --> G[WebGL vertex and index buffers]
  S --> R[WebGL context restore]
  R --> G
```

### R11 — исходные call sites

| Горячая точка R1 | Позиция в исходном bundle | Владелец и операция |
|---|---|---|
| `toString` | `90:36554` | Babylon `MaterialDefines.toString`. Вызов из `StandardMaterial.isReadyForSubMesh` при подготовке эффекта для прозрачного прохода. |
| `advance` | `56:40654` | Voxkera `CharacterAnimator.advance` через `GameRenderer.updateRigs → CharacterPresentationAnimator.advance`. Семплирование треков, построение и копирование поз. |
| `i.onmessage` | `104:302716` | `apps/web/src/local-simulation.ts`, главный поток, callback события Worker с уже полученным `event.data`. |

Позиции восстановлены по исходному `scalability-BKYBEFR0.js` с SHA‑256 `2be1b3a8bdb62a7710161f1e2654ba2f9d901dcfeeda9ae94aef85e278079424`. Повторный 30-секундный профиль R2/R5 использует hidden source maps. В главном потоке CDP наблюдал 14,14 ГБ sampled allocations, из которых 3,34 ГБ пришлись на стек сериализации defines, 2,09 ГБ на ядро аниматора, 2,17 ГБ на приёмник и 1,90 ГБ внутри него на компактный декодер. Стек приёмника включает декодер. Эти значения характеризуют выборку V8 в изоляте страницы. [Исходный профиль R1](raw/r1-attribution.json.0.0.candidate.heapprofile.gz).

В режиме borrowed только рендерер читает позу до следующей операции аниматора. Обычный `advance()` возвращает собственные массивы, которые вызывающий может удерживать. Для Transfer декодер может делить неизменившиеся immutable строки и вложенные координаты. Плотная публикация, новое поколение, новый roster и SAB идут через fresh decode. Авторитетные тики, формат wire, надёжная доставка событий и передача буфера обратно Worker сохранены.

В микропробе на 1 000 строк и 32 публикации количество создаваемых entity/pose/position/facing объектов составило 128 000→4 800 при 10% dirty и повторных чтениях, 128 000→12 407 для того же режима с sidecar у 25% строк и 128 000→128 000 при сплошных обновлениях. Сайдкары продолжают декодироваться по прежней схеме. Проба считает объекты горячих строк. [Сырые счётчики](raw/r11-decode-allocations.json).

В первой сравнительной серии shader defines собирались через `join`. В трёх сериях S3 на 60 / 120 / uncapped sampled allocations в стеке сериализации изменились на +11,3% / +15,4% / +22,4%. В тех же блоках ядро аниматора показало −94,3% / −93,1% / −94,7%, декодер Transfer −77,0% / −83,2% / −82,6%. Общий результат относительно Stage III составил −26,4% / −10,9% / −11,1%. Сборку строки через `join` отклонили. [Парные метрики](raw/r11-joined/summary.json), [сырые прогоны](raw/r11-joined/r11-allocation.json).

В итоговом кандидате одинаковые defines делят уже сериализованную строку в кеше одного рендерера. Хеш выбирает запись, затем сравниваются все ключи, порядок и значения. Кеш вмещает до 64 записей и освобождается при dispose. Во всех девяти S3-прогонах кандидата было по шесть промахов при сотнях тысяч обращений.

| S3, лимит | Фактический FPS Stage III / R2+R5 / R11 | Sampled MB/s Stage III / R2+R5 / R11 | Парная Δ к Stage III | Парная Δ к R2+R5 | p95 кадра R2+R5 → R11, мс |
|---|---:|---:|---:|---:|---:|
| 60 | 59,5 / 59,6 / 59,8 | 357,29 / 339,26 / 195,04 | −46,10% | −43,30% | 18,34 → 18,06 |
| 120 | 87,9 / 108,9 / 110,3 | 445,87 / 504,08 / 251,03 | −43,70% | −50,20% | 14,25 → 12,90 |
| Без лимита | 88,1 / 118,5 / 134,8 | 442,82 / 491,62 / 275,91 | −37,69% | −43,88% | 14,10 → 11,61 |

| Стек, R2+R5 → R11 | Δ MB/s при 60 | Δ MB/s при лимите 120 | Δ MB/s без лимита |
|---|---:|---:|---:|
| Shader defines | −97,68% | −98,75% | −98,96% |
| Ядро аниматора | −92,90% | −94,42% | −92,64% |
| Приёмник снимка в главном потоке | −68,29% | −72,41% | −70,99% |
| Компактный декодер внутри приёмника | −78,40% | −83,15% | −82,62% |

Показаны медианы по трём блокам и медианы процентов внутри пар. Во всех 27 прогонах за окно S3 наблюдалось 599–600 тиков и ноль пропущенных. Снимки для V8 allocation sampling собраны в отдельных восьмисекундных окнах до teardown. Цель −25% к Stage III достигнута в каждом режиме. Установленный лимит 120 FPS в S3 — расписание подачи кадров. На этом стенде тяжёлая сцена стабильно исполнялась медленнее 120 FPS. [Парные сравнения](raw/r11-summary.json), [результаты всех окон](raw/r11-allocation.json), [атрибуция профилей](raw/r11-attribution.json).

В двух дополнительных тройках на S1 все варианты выдержали 119,4–119,7 FPS. Медианы sampled MB/s Stage III / R2+R5 / R11 составили **287,2 / 290,2 / 150,3**. Это сравнение при одной фактической частоте, с 100 врагами и 720p. [Два блока при 120 FPS](raw/r11-target-120.json).

В трёх парах S3 с фиксированными тиками ввода и без V8 sampling p95/p99 кадра составили 12,33/19,73 → 11,43/19,76 мс, первый кадр от навигации 681,93→683,26 мс. Сопоставились все 90 проб по ID и authoritative tick. Input-to-submit p95 составил 206,60→201,80 мс, Δ −4,80 мс, p99 244,86→266,91 мс, Δ +22,05 мс. Snapshot age p95 составил 25,26→25,10 мс, медиана парной Δ +0,99%. [Проверки по фазам](raw/r11-guards-summary.json), [трассы ввода](raw/r11-guards.json).

В двух отдельных 30-секундных парах медиана десяти внутренних GC-точек составила 219,28→217,62 МБ `usedSize`. После dispose значение стабильно на трёх контрольных GC каждого прогона, 59,35→59,49 МБ по медианам прогонов. Backing storage остался около 5,33 МБ в ходе S3 и 4,83 МБ после выгрузки. Счётчики очищены до нуля в четырёх прогонах. Рост живой памяти не наблюдался в этих окнах. [GC-точки и cleanup](raw/r11-retention.json).

### R12 — CPU-источники Geometry

Основной владелец — `MasonryBatch.mesh()`. После построения paving, стен и прочей архитектуры Babylon удерживает позиции, нормали, цвета и индексы как CPU-источники `Geometry`. Эти источники используются при создании GPU-буферов заново. Prefab master делит геометрию со штатными клонами. Два `makeGeometryUnique()` для групп `crypt-rubble` принадлежат только S3, поскольку Babylon 7 хранит атрибуты thin instances на Geometry.

Кандидат сохраняет исходные позиции для culling, bounds и picking, переводит нормали и цвета в `Float32Array` и выбирает `Uint16Array` или `Uint32Array` для индексов по диапазону. Babylon продолжает владеть CPU-источниками для восстановления. Генератор не удерживает рабочие JS-массивы после выпуска Geometry.

| S3 на тике 420, B | Numbers | Typed | Изменение |
|---|---:|---:|---:|
| 200 paving Geometry CPU | 86 783 628 | 47 880 136 | −44,83% |
| Walls Geometry CPU | 34 276 680 | 19 430 088 | −43,31% |
| Вся architecture Geometry CPU | 123 203 120 | 68 565 592 | −44,35% |
| Учтённые Geometry CPU, включая остальную сцену | 135 883 744 | 81 246 216 | −40,21% |
| Учтённые Geometry CPU + позы и transport | 138 718 344 | 84 080 816 | −39,39% |
| Architecture WebGL, логическая ёмкость | 50 521 904 | 50 521 904 | 0% |
| CDP main `usedSize` после GC | 220 329 032 | 127 455 696 | −42,15% |
| CDP main `backingStorageSize` | 7 862 241 | 44 285 007 | +463,26% |

Атрибутированная экономия архитектуры составила **54 637 528 B**, около 39,4% контрольной суммы учтённых Geometry CPU, поз и транспорта. CDP показывает переход части хранения из heap в backing storage. Эту пару счётчиков и логическую ёмкость GL приводим отдельно от атрибуции владельцев. Для `crypt-rubble` найдено только два дубликата геометрии общей ёмкостью 4 128 B. Буферы матриц двух cohorts составили 160 000 + 480 000 B.

Обе ветки прошли CPU picking, 16 динамических замен terrain и выгрузку до нуля мешей, геометрий и материалов. `WEBGL_lose_context` восстановил 1 096 draw calls. Контрольные хеши всех четырёх GPU-буферов выбранной плитки совпали до и после восстановления, общий нормализованный CPU upload digest архитектуры совпал между ветками. Сразу после восстановления в каждой ветке зарегистрирован один `GL_INVALID_OPERATION` перед дальнейшим успешным диагностическим чтением. [Сырые данные S3, heap owners и recovery](raw/r12-geometry-owners-heap.json).

В трёх дополнительных парах Numbers → Typed на сборке с R11 p95 кадра составил 12,04→11,95 мс, p99 20,30→20,58 мс, первый кадр от навигации 664,87→670,24 мс. По 90 совпавшим пробам p95 input-to-submit составил 204,80→209,22 мс, Δ +4,42 мс. Snapshot age p95 составил 26,95→27,11 мс. Пороги пройдены, пропущенных тиков нет. [Парные кадры и ввод](raw/r12-frame-guard-summary.json), [сырые прогоны](raw/r12-frame-guard.json).

### R13 — авторские paving tiles PathOfBydlo

Paving составлял 86,8 МБ числовых CPU-источников и даже после R12 удерживал 47,9 МБ. Политика R13 применяется к существующим плиткам 10×10 игровых единиц. Плитка строится из того же детерминированного рецепта, получает аренду перед render submit, возвращается в ограниченный по страницам и байтам кеш и выгружается при вытеснении после окончания аренды. Prefetch прогревает одну соседнюю плитку за цикл при наличии бюджета. При переполнении видимые плитки получают приоритет, а превышение бюджета фиксируется счётчиком. Ранний AABB-prefilter оказался строже стандартного sphere culling Babylon и пропускал до двух краевых плиток. Исправленная оценка использует консервативную область для сферы Babylon. [Отрицательная проба с AABB](raw/r13/paving-aabb-rejected.json).

| Edge/WebGL, первый вид или пройденный маршрут | Typed eager | Typed paged |
|---|---:|---:|
| Учтённый CPU payload первого вида, B | 45 557 160 | 7 918 680 |
| Из него backing typed arrays, B | 25 677 672 | 4 463 256 |
| Логические WebGL-буферы первого вида, B | 35 617 416 | 6 190 968 |
| Пиковые CPU payload + GL по маршруту, B | 81 174 576 | 19 406 352 |
| Логические плитки | 200 | 200 |
| Пиковые резидентные страницы | 200 | 40 |

При 2 000 логических дескрипторов на том же маршруте пиковый резидентный объём остался **19 406 352 B**. Дополнительные дескрипторы синтетические и используют рецепт той же геометрии. На обычном маршруте было 4 prefetch hits, 100 eviction и 0 превышений бюджета. При искусственном лимите в одну страницу сохранилось всё видимое покрытие. Во всех семи видах совпали хеши видимой геометрии и выборочное чтение GPU, включая восстановление контекста. Хеш авторитетного состояния не изменился во время камеры на паузе. Выгрузка освободила меши, геометрии и материалы. [WebGL, маршруты и lifecycle](raw/r13/paving.json), [eager](raw/r13/paving-eager.png), [paged](raw/r13/paving-paged.png).

| Три пары R13 | Eager, мс | Paged, мс | Результат |
|---|---:|---:|---|
| Прогретый S3, p95 кадра | 12,650 | 11,630 | Парная медиана −8,06%, 2/3 |
| Прогретый S3, p99 кадра | 20,020 | 20,245 | Парная медиана −3,93%, 2/3 |
| Первый кадр S3 от навигации | 700,340 | 551,100 | Улучшение 3/3 |
| Прогретый возврат, CPU до первого submit | 5,555 | 7,475 | +1,920 мс, 1/3 |
| Вход в предзагруженную зону | 11,560 | 6,770 | 2 prefetch hits, 0 cold builds в каждом прогоне |
| Холодный скачок камеры | 5,585 | 23,955 | +18,370 мс, 0/3, 31 cold build за переход |
| Возврат после eviction | 7,610 | 21,610 | +14,000 мс, 0/3, 26 cold builds за переход |

R13 остаётся `PROTOTYPE` с явным переключателем sandbox. Выигрыш по памяти и масштабирование от активной области подтверждены на настоящем Babylon WebGL. Синхронная сборка видимых тайлов при холодном скачке и возврате после eviction нарушает порог задержки. В серии переходов были отключены readback, скриншоты и forced loss. [По блокам S3](raw/r13/s3-screen.json), [окна переходов](raw/r13/paving-transitions.json), [сводка](raw/r13/r13-summary.json).

### Интеграция PathOfBydlo

Ветка `integration/stage-iv-followup` (`7195283`) включает три режима R11 и typed geometry R12 с явным включением в sandbox. Paged paving доступен для воспроизведения R13 при включённом typed geometry. Production build, 174 теста PathOfBydlo, smoke-тесты Voxkera и проверка публичного API прошли. UI smoke подтвердил Transfer и возврат буфера из игрового клиента, управление, HUD и отсутствие page errors. [UI-проверка](raw/r12-r13-integration-ui.json), [игровой кадр](raw/r12-r13-integration-desktop.png).

### Воспроизведение R11–R13

Контроль Stage III — `f86fc5a` с [диагностическим патчем](game-audit.patch) и исходными пакетами 0.3.0. Сборку контроля создаёт `run-game.ps1 ControlBuild`. R11 проверялся в `stage-iv-r11` на `2f3bfbe`. Итоговая игровая работа, включая tarballs, собрана в соседнем `stage-iv-followup`. [Переносимый игровой патч поверх `486297f`](game-followup.patch).

```powershell
# Корень Voxkera integration-stage-iv. Игровые worktrees находятся рядом.
& research/stage-iv/run-game.ps1 ControlBuild
& research/stage-iv/run-followup.ps1 R11Allocation
& research/stage-iv/run-followup.ps1 R11Target120 -Blocks 2
& research/stage-iv/run-followup.ps1 R11Guards
& research/stage-iv/run-followup.ps1 R11Retained -Blocks 2
node --import tsx tests/smoke-character-runtime.ts
npm run check:api
```

```powershell
# В каждом игровом checkout перед запуском. Offline подходит с заполненным npm cache.
npm ci --offline --ignore-scripts --no-audit --no-fund

# r12-game на 724b616
node scripts/benchmark-scalability.mjs --build-only
node scripts/check-stage-iv-geometry.mjs --heap --after-tick=420

# r13-game на 02d5547
node scripts/benchmark-scalability.mjs --channel=msedge --stage-iv=experiment --blocks=3 --case=enemies=1000,props=10000,resolution=1440,animation=partial,visible=25,terrain=mass,seconds=10 --control-flags=bounds=affine,snapshotTransport=transfer,architectureGeometry=typed,pavingResidency=eager --candidate-flags=bounds=affine,snapshotTransport=transfer,architectureGeometry=typed,pavingResidency=paged --output=artifacts/stage-iv-r13/s3-screen.json
node scripts/check-stage-iv-paving.mjs --screenshots
node scripts/check-stage-iv-paving.mjs --transition-blocks=3

# stage-iv-followup с интегрированными API
npm run verify
$r12Control = 'bounds=affine,snapshotTransport=transfer,animationPose=borrowed,shaderDefines=reuse,snapshotDecode=share-unchanged,architectureGeometry=numbers'
$r12Candidate = $r12Control.Replace('architectureGeometry=numbers', 'architectureGeometry=typed')
node scripts/benchmark-scalability.mjs --channel=msedge --stage-iv=experiment --blocks=3 --fixed-input-ticks --input-probes=30 --case=enemies=1000,props=10000,resolution=1440,animation=partial,visible=25,terrain=mass,durability=stress,seconds=10,presentationFps=uncapped "--control-flags=$r12Control" "--candidate-flags=$r12Candidate" --output=artifacts/stage-iv-followup/r12-frame-guard.json
npm run build
$env:BROWSER_CHANNEL = 'msedge'
npm run test:ui -- --stage-iv-followup
```

Для атрибуции после прогона из корня `stage-iv-r11` передайте `apps/web/dist-scalability` и файлы `*.heapprofile` команде `node scripts/summarize-allocation-profile.mjs` с `--output=<атрибуция.json>`. Затем `node research/stage-iv/r11-summary.mjs <прогоны.json> <атрибуция.json> <сводка.json>` из корня Voxkera. Архивы профилей и source maps принимаются в gzip. [Контрольные суммы исходных и сжатых данных](manifest.json).

## Финальная приёмка R2 + R5 + R11 + R12

Итоговая игровая сборка использует PathOfBydlo `a7b57e1` с runtime `7195283` и артефакты Voxkera из `945e8c9`. Контроль — архивная сборка Stage III `f86fc5a` с диагностическим патчем и исходными пакетами 0.3.0. Bench runner перед прогонами проверяет SHA‑256 каждого файла архивной сборки. В каждой паре совпали хеш боевого сценария, seed, разрешение, полнота анимации, эффекты и настройки теней.

```text
bounds=affine
snapshotTransport=transfer
animationPose=borrowed
shaderDefines=reuse
snapshotDecode=share-unchanged
architectureGeometry=typed
pavingResidency=eager
```

### Семь пар S1–S3

42 окна по 10 секунд после прогрева, Windows и Edge с NVIDIA RTX 5070 Ti Laptop GPU через ANGLE/D3D11. Порядок контроль/кандидат менялся между блоками. В чистой серии отключены V8 allocation sampling, GL audit и искусственные нажатия. Worker обеих веток выполнял сценарий с тем же фиксированным шагом.

| Сценарий | Frame p50 / p95 / p99, мс, Stage III → финал | Парная Δ p95 | CPU / GPU p95, мс | Первый кадр, мс |
|---|---|---:|---|---:|
| S1 | 5,19 / 9,78 / 12,80 → 4,66 / 8,94 / 11,52 | −8,08%, 4/7 | 8,31 / 4,65 → 8,05 / 4,59 | 704,04 → 685,45 |
| S2 | 10,81 / 15,99 / 19,05 → 9,70 / 14,33 / 16,53 | −9,33%, 6/7 | 13,86 / 6,79 → 12,72 / 6,44 | 712,84 → 717,00 |
| S3 | 14,16 / 23,99 / 34,69 → 9,99 / 18,08 / 26,95 | −27,96%, 7/7 | 18,09 / 7,21 → 14,86 / 6,95 | 805,55 → 837,57 |

Медианы p95 и p99 кадра и первого кадра прошли относительные пороги во всех трёх сценариях. На этом хосте S1 в обеих ветках вышел за ориентир 8,33 мс, S2 и S3 уложились в 16,67 и 33,33 мс. Все 42 окна завершились без пропущенных авторитетных тиков. [Парные метрики](final/s1-s3-summary.json), [сырые окна](final/s1-s3.json).


### Фиксированный ввод и возраст снимка

В диагностическом контроле Stage III использована та же исходная версия 0.3.0 и стенд с фиксированными тиками. Во всех шести окнах применены все 130 команд на назначенных тиках. Для задержки до submit использованы пары с наблюдаемым движением в обеих ветках.

| Сценарий | Совпавшие наблюдения | Input-to-submit p95, мс | Snapshot age p95, мс |
|---|---:|---|---|
| S1 | 125 | 253,10 → 256,76 (+3,65 мс) | 14,78 → 13,02 |
| S2 | 81 | 290,36 → 287,88 (−2,48 мс) | 32,84 → 28,05 |
| S3 | 130 | 242,24 → 238,05 (−4,20 мс) | 38,31 → 31,47 |

Все измерения p95 уложились в относительный порог +10%. Raw содержит сведения о пробах, для которых движение не наблюдалось до следующей команды. [Пробы и фазы](final/input.json), [парная сводка](final/input-summary.json).

### Учёт ресурсов S3 на тике 420

У контроля и кандидата совпали авторитетный хеш состояния, номер тика, порядковый номер события и состав из 829 Geometry. CDP учитывает уникальные CPU-массивы Geometry и их backing stores. Матрицы экземпляров входят в этот граф. Передача снимков добавляет отдельную ёмкость бинарного пула только в финальном режиме.

| Область, B | Stage III | Финал |
|---|---:|---:|
| CPU-источники Geometry | 135 883 140 | 81 245 612 |
| Отдельное backing-хранилище поз | 2 177 024 | 2 177 024 |
| Бинарная арена транспорта | 0 | 657 576 |
| Логические WebGL-буферы | 58 384 660 | 58 384 660 |
| **Сумма наблюдаемых ресурсов** | **196 444 824** | **142 464 872** |

Измеренная ёмкость снизилась на **53 979 952 B (27,48%)**. В это число входят выделенные байты CPU и логические байты WebGL, где это отдельные копии. Память драйвера, текстуры, Wasm, полный объектный граф Worker и скрытые резервирования браузера вне этого охвата. После dispose счётчики мешей, геометрий и материалов в обеих ветках дошли до нуля. Счётчик GL показал после dispose одинаковые 3 523 584 B до закрытия страницы. [Сырые данные и SHA диагностических bundle](final/s3-retained.json).

### Три цели Stage IV

| S3 | Stage III → финал | Изменение | Окна |
|---|---:|---:|---:|
| Наблюдаемый синхронный CPU транспорта | 79,68 → 35,46 мс/с | −56,59% | 3 пары |
| Sampled allocations в основном V8 isolate | 429,61 → 289,65 МБ/с | −33,79% | 3 пары |
| Учтённая ёмкость ресурсов | 196,44 → 142,46 МБ | −27,48% | Контроль и кандидат на тике 420 |

Для трёх пар показаны медианы режимов и медианы процентов внутри пар. Цель −25% достигнута в каждом измеренном домене. CPU транспорта складывает синхронный `postMessage`, явное кодирование Worker и явное декодирование главного потока, где они выполняются. CPU нативной десериализации и ожидание доставки вне счётчика. V8 sampling использует один и тот же интервал 32 768 B и отдельные восьмисекундные окна, закрытые до teardown. [Медианы и пары](final/s3-metrics-summary.json), [сырые окна](final/s3-metrics.json), [методика](final/method.md).

### Picking, sockets, восстановление WebGL и выгрузка

В финальном S3 на тике 420 реально работали R2 Transfer, R5 affine, все три пути R11 и R12 typed. Тест зафиксировал 834 чтения Transfer и 834 возврата с detachment, 17 993 обновления bounds, 87 395 заимствованных поз и 242 749 попаданий в кеш shader defines. R12 удерживал 600 typed views у 200 paving Geometry.

До и после потери WebGL-контекста выбраны те же два `ash-stalker`. Максимальная ошибка сокета `jaw` составила 1,243 × 10⁻⁶ при допуске 2 × 10⁻⁵. После восстановления выполнено 1 096 draw calls. Содержимое четырёх GPU-буферов выбранной плитки, 20 640 B, совпало побайтно. Общий digest архитектуры и 16 динамических замен также проверены. Перед диагностическим чтением зарегистрирован один `GL_INVALID_OPERATION`, последующие операции прошли.

Выгрузка завершила Worker и освободила оба attachment. Счётчики мешей, геометрий, материалов, трансформаций, текстур и персонажей дошли до нуля. [Финальный аппаратный сценарий](final/correctness/runtime.json).

### H23, H27 и replay

- **H23.** Выполнены 2 151 Node-проверка контрактов и по 10 015 проверок мешинга через TypeScript и закреплённый Wasm Scalar. В прогоне Scalar 8 942 случая исполнились в Wasm и 1 073 использовали предусмотренный TypeScript fallback. На аппаратном WebGPU прошли 1 044 проверки, 3 проверки resident raster и 6 проверок lifecycle. SIMD и Native Rust не пересобирались, так как на хосте нет Rust toolchain. [Контракты](final/correctness/h23-contracts/extended-iq9PJq/summary.json), [мешинг](final/correctness/h23-meshing/extended-olm5Q3/summary.json), [браузер](final/correctness/h23-browser/summary.json).
- **H27.** Полный блок W0–W7 прошёл все 14 workload fixtures и сверку с закреплённым эталоном `pilot-DOEG91`. Проверены 5 000 Owl, параллельная работа двух Worker с вводом, отмена, quota, выгрузка, три доставки и рестарт. [Полный блок](final/correctness/h27/pilot-jEXhKv/summary.json), [сверка эталона](final/correctness/h27-replay-proof.json).
- **Replay.** Все 9 трасс за 10 800 тиков совпали с Stage III по хешам состояния и событий. Три браузерных сценария дали одинаковые снимки и итоговые хеши в Node, Edge и на авторитетном сервере. Также прошли 14 целевых Vitest-тестов и проверки character runtime и packed batch. [Хеши Stage III](final/correctness/combat-replay-control.json), [хеши финала](final/correctness/combat-replay-candidate.json), [браузерные трассы](final/correctness/combat-browser-replay.json).


### Финальный S7

| Метрика | R2 + R5 + R11 + R12 |
|---|---:|
| Измеренное окно | 1 800,006 с |
| Авторитетные тики / пропуски | 108 000 / 0 |
| Frame p50 / p95 / p99 | 6,72 / 11,98 / 18,92 мс |
| CPU / GPU p95 | 10,20 / 3,99 мс |
| Надёжные события, получено / применено, с прогревом | 480 789 / 480 789 |
| Пропуски публикаций Writer / коалесцированные тики показа | 0 / 240 |
| Бинарная арена транспорта | 657 576 B |
| Меши / материалы / живые экземпляры после выгрузки | 0 / 0 / 0 |
| После повторной загрузки | 600 тиков, 0 пропусков, 4 095/4 095 событий, teardown 0/0/0 |

Все 30 промежуточных точек показали ноль пропущенных авторитетных тиков. Исход боя остался открытым, хеш сценария совпал с ранее сохранённым 30-минутным Stage III. Финальный soak собирал Stage IV audit и forced GC каждые 120 секунд. [Финальный soak и reload](final/soak.json), [контрольные точки](final/soak.json.checkpoints.ndjson), [архивный S7 Stage III](raw/s7-control.json).

Во время боя heap после GC вырос с 125,32 МБ до 187,44 МБ на последней точке до выгрузки. В heap входят истории стенда, которые удерживают 3,95 млн числовых отсчётов до конца окна. Доля каждого источника роста памяти отдельно не атрибутирована. В трёх проверках после первой выгрузки `usedSize` оставался 82,31 МБ, backing storage 4,67 МБ. Короткая повторная загрузка проверена по счётчикам ресурсов и доставки. [Сырые GC-точки](final/soak.json).

### Production defaults и версии пакетов

Решение `CONDITIONAL_OPT_IN`. Профиль R2 + R5 + R11 + R12 прошёл проверку на Babylon WebGL с Windows, Edge и ANGLE/D3D11. Штатные defaults sandbox фиксируются как `clone / corners / fresh / owned / stock / numbers / eager`. Для этого решения учитывались охват игровой проверки одним настольным стеком и p95 S1 выше ориентира 8,33 мс. Профиль включается явными параметрами из начала раздела. R13 остаётся отдельно проверяемым прототипом.

Production bundle `a7b57e1` пересобран Vite 8.3.6. Все 95 файлов побайтно совпали с ранее проверенной production-сборкой runtime `7195283`. Зафиксированы Babylon.js 7.54.3, Playwright 1.56.1, Node 26.13.0 и шесть пакетов Voxkera версии 0.3.0 с отдельными SHA‑256. [Итоговый manifest](final/manifest.json), [SHA production bundle](final/production-bundle.json), [решение по defaults](final/production-defaults.json).

### Команды финальной приёмки

Команды ниже запускаются из `integration-stage-iv`. Сборка `stage-iv-followup` зафиксирована на `a7b57e1`. При переносе поверх `486297f` последовательно применяются [патч runtime](game-followup.patch) и [патч финального бенчмарка](final/benchmark.patch). Для отдельной проверки picking, sockets и recovery используется [диагностический патч](final/runtime-check.patch), соответствующий `dbc4b78`.

```powershell
$stageIVOutput = Join-Path (Get-Location) 'artifacts/stage-iv-final-repro'
& research/stage-iv/run-game.ps1 ControlBuild
& research/stage-iv/run-game.ps1 CombinedControlBuild
& research/stage-iv/final/run.ps1 Pairs -Output $stageIVOutput
& research/stage-iv/final/run.ps1 Metrics -Output $stageIVOutput
& research/stage-iv/final/run.ps1 Input -Output $stageIVOutput
& research/stage-iv/run-final-correctness.ps1 -Phase Headless -SkipEngineBuild -Output "$stageIVOutput/correctness"
& research/stage-iv/run-final-correctness.ps1 -Phase Browser -SkipEngineBuild -H27Blocks 1 -Output "$stageIVOutput/correctness"
& research/stage-iv/final/run.ps1 Soak -Output $stageIVOutput
```

Начальная установка пакетов и сборка движка описаны выше. `-SkipEngineBuild` подходит после сборки зафиксированных источников. Команда точной пробы памяти и формулы приведены в [протоколе измерения](final/method.md). Для восстановления контекста в `stage-iv-final-check` выполнены команды `node scripts/benchmark-scalability.mjs --build-only` и `node scripts/check-stage-iv-geometry.mjs --final --after-tick=420`.
