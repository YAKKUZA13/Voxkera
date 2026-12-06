# H32 — протокол GPU-пакетов геометрии

База `3cb07cc4ce77b9cdc7df8e22bbf3103071d0fb68`. Сборка esbuild использует явный alias на production entry `packages/voxel-core/src/voxel-greedy.ts` из этой рабочей копии. В build.json входят реальные пути и SHA-256 всех входов сборки. Pinned H23 scalar V05 загружается по явно указанному пути, сверяет SHA двоичного файла и копируется в каталог конкретного запуска вместе с JS-обвязкой. Пакеты, публичные API и production defaults остаются исходными.

## Выбор ядра

V14 рассчитывал высоты, четыре бита границы и верхнюю поверхность. Полноценная видимая поверхность использует соседние чанки, все шесть направлений, материалы, полости и AO. H23 раскрывает прямоугольники до набора unit faces, проверяет материал и AO каждого угла, границы, ориентацию, отсутствие повторов и швы. H24 показывает, что dirty bricks меняют количество геометрии и draw calls даже при эквивалентной поверхности.

Штатный CPU-путь для профиля `greedyChunk → exact typed writer`. Пять случаев, 11 чанков, seed 417, два прогрева каждой схемы и три чередующихся повтора. V8 sampling в отдельных процессах. Профиль меняет только аргументы существующего `meshGreedy`. Для каждого чанка сверяются байты writer stock/instrumented и H23 surface. Отношение полного инструментированного прохода к stock в пяти случаях составляет 0,89–1,08. Стадии оценены отдельно. [Профиль](results/profile/summary.json)

| Нагрузка | Stock, мс | Mask, мс | Merge, мс | Emit, мс | Clip и pack, мс |
|---|---:|---:|---:|---:|---:|
| Sparse 16³ × 1 | 0,629 | 0,217 | 0,050 | 0,079 | 0,066 |
| Solid 32³ × 4 | 25,780 | 13,249 | 0,591 | 0,040 | 0,058 |
| Mixed 32³ × 4 | 39,467 | 12,017 | 2,263 | 12,760 | 3,018 |
| Checkerboard 32³ × 1 | 80,560 | 13,268 | 6,063 | 38,486 | 12,500 |
| Mixed 64³ × 1 | 57,310 | 19,899 | 4,141 | 19,376 | 4,768 |

Fixed kernel выбран по повторяемой цене mask на пяти профилях. Стадия классифицирует exposed faces, material и corner AO. Variable путь считает грани, вычисляет exclusive prefix по вокселям и workgroups, затем записывает компактные записи. Эмиссия у checkerboard и смешанной геометрии оценивается отдельно. Greedy partition остаётся самостоятельным этапом. [H23](../h23/README.md) · [H24](../h24/README.md) · [V14](../../docs/engineering/terrain-compute.md).

## Входы и сравнения

`h32-voxel-batch/v1` использует production `makeWorld` и его `prepare`. Seed 417 для всех прогонов. X меняется быстрее Y и Z, массив содержит halo в один воксель. Снимки H24 используют исходные workload-команды и `brush`/`paint`. Mixed генерирует многоуровневый грунт, боковые поверхности и внутренние полости. H24 seam измеряет только dirty regions 8³, coalesced replay измеряет полные dirty chunks каждого immutable поколения отдельно. В рендере edit стенда участвуют затронутые регионы данного replay. Реальный ассет мир и H27 остаются условием интеграции.

- Матчинг layout. `unit-ts` создаёт те же fixed words и compact unit words на CPU с переиспользованием маски. Оба рисуют через общий WebGPU shader compact faces. `gpu-resident` использует индекс в GPU storage и GPU-written indirect count. Классификация, scan, emit и indirect draw размещаются в одном command encoder. После проверки актуальности результат отправляется одним submit в том же JS turn. CPU ждёт общий fence после draw, geometry/status readback отсутствует. Отдельные времена compute/draw измеряются timestamp queries в диагностике. Stale/loss correctness использует отдельный физический settle до попытки публикации.
- Контроль штатной геометрии. `greedy-ts` и проверенный `greedy-wasm-scalar` используют готовые terrain writer и типизированный транспортный layout. При выборе TS fallback V05 отдельно сохраняет число действительных Wasm-вызовов. H23 сравнивает surface, AO, material и seams. Greedy меняет количество треугольников, объём данных и загрузку растеризатора. Для этих пар сравнивается эксплуатационный путь, а не одинаковая работа.
- Контроль readback. `gpu-readback-expanded` возвращает count/status и всю резервированную часть compact words через staging за одну синхронизацию, раскрывает фактический префикс в CPU vertices/indices, загружает их в общий WebGPU render. Стоимость лишних байтов видна в raw. Для largest cells readback исключён до замеров из-за дополнительного бюджета полной резервации, staging и expanded output.
- Первый полезный чанк. От начала обработки общего immutable halo до первого операционного draw, завершённого по GPU queue fence. Затем остальные чанки и итоговый draw. Фаза завершения включает одинаковую разбивку на первый чанк и оставшуюся пачку. GPU fence и headless представляют программную готовность, время до дисплея отдельной метрики здесь не имеет.

## Протокол запуска

Power preference `high-performance`, Edge headless, `--enable-unsafe-webgpu`, viewport 384×256, DPR 1, оборудованию и limits соответствует отдельный environment. Первичный физический probe показывает Nvidia Blackwell non-fallback, default storage binding 128 МиБ, maxBuffer 256 МиБ, timestamp-query. Pinned Firefox 142 возвращает null adapter и подключает CPU/WebGL2 fallback. Прочие устройства остаются вне проверенной выборки. Cold job означает первый вызов варианта на данном входе после подготовки общего device/pipelines, а setup и создание adapter/device хранятся отдельно. Блок использует отдельный browser context/device, driver и процесс браузера остаются общими. Порядок варьируется по номеру блока и повтору.

Основная матрица в [campaign.mjs](campaign.mjs). Mixed 16³, 32³ и 64³, соседние размеры батча 1/4/16 и 32³×64. Sparse и solid 32³×16, checkerboard 32³×4, H24 seam bricks/8 и четыре поколения burst, отдельная mixed32×4 серия с четырьмя draw проходами на визуальный ответ. Вся сетка 16/32/64 × 1/4/16/64 проходит device/buffer preflight. 16³×64 не входит в основную парную серию, 64³×64 ограничен общим бюджетом. Отдельная fixed диагностика выполняется по пяти строкам исходного CPU профиля.

Основной показатель сравнения — медиана парных отношений first-ready p50, дополнительно completion p50, ресурсные байты, counts и выигранные блоки. Семь блоков, четыре warm повтора, один cold job на вариант и нагрузку. Отдельная input диагностика запускает такое же геометрическое действие доверенным KeyD в matched Edge controls. Сохраняет время event, handler и первого завершённого offscreen draw, а также интервалы headless rAF, пересекающие обработку. Это latency запуска по вводу. Ввод во время другой активной задачи и H27 остаются отдельными проверками. p95 при n=28 exploratory. Gate H32 для целевых больших батчей ≥1,25× p50 end-to-end или ≥20% p95 frame/input, ≥6/7 парных блоков и соседние размеры для заявляемого порога. Объём данного прогона позволяет оценить p50. Отсутствие подтверждённого H27 regression gate запрещает default adoption.

Переменный output ограничен на уровне предельного числа переходов `3 × side² × (side+1)`, 128 МиБ суммарного logical GPU buffer budget включая цели рендера. Это не оценка VRAM. При preflight отказе вычислять TS. Шейдерный overflow возвращает count, zero indirect draw и оставляет output как до запуска. В correctness контуре стадию публикации проходят только актуальные dependency stamps и известный статус. Loss запрещает публикацию pending GPU entry, затем восстанавливает CPU/WebGL2 путь. Эмуляция driver reset и реального OOM не входит в план.

```powershell
node research/h32/profile.mjs
node research/h32/browser.mjs --smoke
node research/h32/browser.mjs --smoke --browser firefox --executable D:/projeckt/Voxkera/artifacts/research/playwright-browsers/firefox-1495/firefox/firefox.exe
node research/h32/browser.mjs --pilot --wasm D:/projeckt/Voxkera/artifacts/h23/scalar
node research/h32/browser.mjs --main --wasm D:/projeckt/Voxkera/artifacts/h23/scalar
node research/h32/browser.mjs --fixed
node research/h32/browser.mjs --input
```
