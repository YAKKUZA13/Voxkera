# H25 — GPU visibility culling

Исследование сравнивает штатный CPU traversal Babylon и три пути с одинаковым нативным WebGPU-рендером. Согласованные варианты, нагрузка, измерения и область применимости описаны в [FREEZE](FREEZE.md) и [protocol.json](protocol.json).

## Проверка и запуск

```powershell
node research/h25/selftest.mjs
node research/h25/run.mjs --build-only
node research/h25/run.mjs --campaign=smoke
node research/h25/run.mjs --campaign=audit
node research/h25/run.mjs --campaign=profile
$env:PLAYWRIGHT_BROWSERS_PATH='D:/projeckt/Voxkera/artifacts/research/playwright-browsers'
node research/h25/run.mjs --campaign=lifecycle --browser=firefox
node research/h25/run.mjs --campaign=main --blocks=7 --proof=artifacts/research/h25/<audit-run>/correctness.json
```

Для нового прогона передайте путь его отдельного audit в `--proof`. Runner сверяет версии входов, точную матрицу и диагностическое прохождение каждого backend перед main. Выбор отдельных сценариев выполняется через `--scenarios=uniform-10k,groups-400-sparse-10k`. На Windows main по умолчанию использует установленный Edge и ANGLE D3D11 для штатной Babylon линии. Браузер и фактический WebGPU adapter сохранены в результатах.

## Correctness

Node selftest проверил 266 комбинаций frustum, camera motion и динамического состояния. Независимая проверка поймала искусственно потерянную видимость, неверную строку ID и выход за capacity. Доказательство H29 использует исходный Copper Owl, 1 392 вершины и 696 треугольников в статичном bind pose.

Нативные варианты сверены по ID и диагностическим raster hashes. Для Babylon oracle использует независимых геометрических свидетелей исходного меша с учётом более точных bounds штатного backend.

В forced overflow тесте ёмкость group 0 намеренно установлена в 7. Счётчик indirect остался 7, зафиксировано 943 переполнения и только 7 строк частичного диагностического вывода. Нормальный режим выделяет каждой группе её полный исходный count, валидирует размещение и даёт каждой строке один compute invocation. Это обеспечивает достаточную ёмкость по конструкции для принятого набора. Прототип не принимает произвольную ёмкость для полноценных resident публикаций.

Проверка late readback отбросила старое поколение. Уничтожение устройства отклонило активный mapAsync с AbortError и дало `lost.reason=destroyed`. Затем тот же тестовый world отрисован на штатном Babylon. Firefox 142.0.1 в headless запустил сценарий fallback при отсутствии WebGPU adapter. Отдельно проверен контекст с отключённым `navigator.gpu`. Штатный CPU picking и SpatialHashXZ находятся за границей замены.

## Результат

Основной прогон на NVIDIA GeForce RTX 5070 Laptop GPU, AMD Ryzen 9 8940HX, headless Edge 158.0.4370.61, Babylon 7.54.3. WebGPU выбрал аппаратный адаптер `nvidia/blackwell`, `isFallbackAdapter=false`. Прошли 413/413 испытаний в 15 конфигурациях по 7 парных блоков. В нативном resident-контуре после прогрева зафиксированы 5 040 кадров, 338 688 вызовов `drawIndexedIndirect` и 0 байт чтения visibility/geometry в CPU. Во внешнем audit прошли 270 проверок нативных вариантов и 84 проверки штатного Babylon. Ни одного пропущенного ID, два консервативных пограничных включения в GPU stress, совпадение диагностических raster hashes для трёх matched-вариантов. [Среда](results/main-SuXFU6/environment.json) · [Независимая сверка архива](results/verification-main.json) · [Audit](results/audit-WJVxfW/correctness.json).

Таблица сравнивает два нативных пути с одной геометрией, шейдером и камерой. Время CPU и p95 интервала — медианы по блокам. Отношение CPU — медиана **парных** отношений typed CPU / resident по блокам. Порог в отдельном блоке — отношение ≥1,25, то есть сокращение минимум на 20%.

| Сцена | Видимость p50 | CPU typed → resident, мс | Отношение CPU | Блоки ≥1,25 | p95 submit typed → resident, мс |
|---|---:|---:|---:|---:|---:|
| Uniform 1 тыс., 1 группа | 25,00% | 0,100 → 0,080 | 1,179× | 2/7 | 7,055 → 7,050 |
| Owl 1 тыс., 1 группа | 24,00% | 0,090 → 0,080 | 1,000× | 0/7 | 7,040 → 7,045 |
| Uniform 10 тыс., 1 группа | 24,88% | 0,250 → 0,095 | 2,842× | 7/7 | 7,070 → 7,055 |
| Uniform 50 тыс., 1 группа | 24,87% | 0,955 → 0,090 | 9,611× | 7/7 | 7,065 → 7,060 |
| Uniform 100 тыс., 1 группа | 24,855% | 1,840 → 0,080 | 23,625× | 7/7 | 7,065 → 7,035 |
| 10 тыс., 40 групп | 24,88% | 0,270 → 0,100 | 2,842× | 7/7 | 7,080 → 7,065 |
| 10 тыс., 400 групп | 24,89% | 0,435 → 0,215 | 1,925× | 7/7 | 7,150 → 7,130 |
| 10 тыс., 400 групп | 5,00% | 0,355 → 0,215 | 1,583× | 6/7 | 7,100 → 7,120 |
| GPU stress, 10 тыс., 40 групп | 90,77% | 0,295 → 0,105 | 2,765× | 7/7 | 7,100 → 7,090 |

В однотипных сценах с 10 тыс. объектов и фактическими 5%, 50%, 95% видимости отношение CPU составило 1,952×, 3,389×, 3,059×. Все три случая прошли порог в 7/7 блоков. При телепорте камеры p50 отношения CPU 2,667×, при движении объектов 2,200×, при смене активности заранее выделенных строк 2,300×. Полный цикл аллокаций при spawn/despawn находится за пределами этого контроля. Разрешение стенда по размеру сцены ставит границу наблюдаемого эффекта между 1 и 10 тыс. для однотипной сцены. Максимальный проверенный размер — 100 тыс. объектов, физический предел платформы не измерялся. [Все вариации и пары](results/main-SuXFU6/summary.json) · [График CPU, cadence, visibility, encode](results/plots/matched-controls.png).

При переходе с одной группы на 400 encode на resident вырос с 0,035 до 0,165 мс при ~25% видимости. При 5% видимости resident кодирует все 400 команд и тратит 0,160 мс. Typed CPU подаёт только непустые группы и тратит 0,145 мс. В отдельном audit медиана — 289 непустых групп из 400, при 500 выбранных экземплярах. Ненулевые args и выбранные экземпляры для resident наблюдаются в отдельном audit. Штатный Babylon WebGL2 на uniform 100 тыс. дал 56,335 мс CPU и 62,135 мс p95 submit; линия включает обход графа Babylon, другой material/backend и CPU submission. Её значения не входят в matched gate. [Группы и indirect-команды](results/plots/indirect-commands.png) · [Сводка](results/main-SuXFU6/summary.json).

Ни одна resident-пара не достигла 1,15× по p95 submit. Warm окно содержит 48 подтверждённых submit и 47 полных интервалов на испытание, всего 19 411. Перед регистрацией warm кадров сбрасываются `previousRaf` и `previousSubmit`. Первый submit входит в счётчик кадров с пустым предыдущим интервалом. Отдельная величина `samples[0].submitAt - result.start` даёт медиану задержки до первого warm submit по всем испытаниям каждого пути: 7,543 мс Babylon, 0,630 мс typed CPU, 3,625 мс readback, 0,465 мс resident. Физическое предъявление кадра не измерялось. В uniform 100 тыс. из 84 доверенных событий следующий отрисованный маркер подтвердил 37 Babylon и все 84 у каждого matched-пути. У Babylon 47 событий перекрыты последующим маркером. Сравнение задержек только по подтверждённым событиям в этом режиме неравноценно. [Сырые строки и input coverage](results/main-SuXFU6/trials.ndjson.gz).

В uniform 100 тыс. readback копировал 400 024 байта за кадр и давал по медианам блоков 2,850 мс ожидания `mapAsync`/возврата управления, 0,140 мс host copy/validate и 3,115 мс wall-to-submit. Для resident результат — 0 байт readback, 192 байта upload и 0,060 мс wall-to-submit. В отдельном timestamp профиле на uniform 100 тыс. typed CPU p50 составил 2,272 мс CPU при 0,0655 мс GPU render. В тяжёлом пиксельном контроле p50 GPU render составил 0,590 мс у обоих путей, а p95 submit остался около 7,1 мс. Такой профиль подтверждает перенос доминирующей работы на GPU внутри контроля. Насыщение полного кадра браузера не измерялось. Шаг зафиксированных timestamps ≈0,0655 мс, нулевые значения находятся ниже разрешения. [Профиль timestamp-query](results/profile-Pkw2gY/profile.json) · [Таймер до исправления и diff](results/readback-timing-v1/readback-timing.diff).

Учитываемые GPU-буферы вместе с оценкой depth увеличились с 1,528 до 1,833 МиБ на 10 тыс., с 4,122 до 5,648 МиБ на 50 тыс. и с 7,364 до 10,416 МиБ на 100 тыс. Отношения 1,20×, 1,37×, 1,414×. CPU-сторона compute сохраняет дополнительный staging-массив bounds 32 байта на строку, около 3,05 МиБ для 100 тыс., сверх общих массивов мира. Измерений пикового heap/RSS и физической VRAM в стенде нет. Зафиксированные лимиты устройства составили 256 МиБ на буфер, 128 МиБ на storage binding, 65 535 workgroups на измерение. Для uniform 100 тыс. время инициализации до первого submit с геометрией составило 7,705 мс typed CPU, 8,210 мс readback и 5,710 мс resident по медианам блоков. Пиксельное доказательство выполнялось в audit отдельно. [Учёт ресурсов и cold](results/main-SuXFU6/summary.json) · [Лимиты устройства](results/profile-Pkw2gY/profile.json).

## Решение H25

- Сохранить штатную CPU-видимость Babylon, `SpatialHashXZ` и игровой picking в Voxkera. Для малого нативного набора ориентир — typed CPU. В проверенных сценах размером 1 тыс., включая модель H27 Copper Owl, CPU-порог не подтверждён.
- Оставить GPU-resident frustum path opt-in для нативного стенда с CPU-доминантной стоимостью culling, подтверждёнными GPU limits, проверкой capacity и 10–100 тыс. объектов в испытанных layouts. При множестве малонаселённых групп проверять время encode и количество фактических непустых команд. Readback оставить диагностическим и сравнительным путём.
- Сохранить групповой layout H29 как вход. Cull bounds — запись 32 байта на строку с Float32-центром/радиусом и UInt32 group/liveness. Индексы выбранных строк UInt32 пишутся в назначенные group slices ёмкостью до исходного числа объектов. Каждая группа получает стандартные 20-байтовые indexed args с `firstInstance=0`. Vertex shader читает соответствующий slice из storage. Это одна draw-команда на группу, без предположения о multi-draw. Для потери устройства и неподдерживаемой платформы штатный путь проверен с отдельным независимым visibility oracle. [WGSL](compute.wgsl) · [Группировка](h29/grouping-contract.json) · [Firefox и fallback](results/lifecycle-4HH33T/lifecycle.json).
- Включение в рабочий renderer заблокировано контрактом Babylon 7.54.3. Доступный public путь подаёт CPU instance count и не принимает собранные GPU списки и args. Для рабочей интеграции потребуются проверенный адаптер backend, бюджет логических буферов и памяти с H31 и повтор H27 на реальном потребителе именно с интегрированным путём. H27 с этим кандидатом не запускался. [Аудит исходного пути](FREEZE.md).

## Переносимый набор

`results` содержит raw gzip, конфигурации, хеши, один точный browser bundle, smoke, trace device loss, оба профиля/audit и итоговые графики. Для нового локального запуска runner пишет в `artifacts/research/h25`. Команды ниже читают уже сохранённые результаты.

```powershell
node research/h25/verify.mjs research/h25/results/audit-WJVxfW/correctness.json research/h25/results/main-SuXFU6
python research/h25/plot.py research/h25/results/main-SuXFU6/summary.json --audit research/h25/results/audit-WJVxfW/correctness.json --out artifacts/research/h25/plots
```

[Манифест SHA-256 и размеров](results/archive-manifest.json) · [Warm baseline](results/main-SuXFU6/config.json) · [Smoke на аппаратном Edge](results/smoke-Fx1wCK/config.json).
