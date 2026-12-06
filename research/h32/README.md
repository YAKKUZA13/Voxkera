# H32 — GPU-пакеты геометрии

**Решение — экспериментальный opt-in для изолированного WebGPU стенда.** На Mixed 32³ с пакетами 4 и 16 первый полезный draw готов в 1,37× и 1,33× быстрее matched TS. На Mixed 64³ с пакетами 4 и 16 получено 3,35× и 3,51×. В каждой из этих пар выиграли 7 из 7 блоков. Резервирование растёт до 106,97 МБ на Mixed 64³×16. Внедрение в штатный движок требует собственного бюджета памяти, проверки рендера и H27.

Чанк получает те же материалы и halo, что и в штатном CPU mesher. GPU вычисляет видимость граней и AO, затем считает длину, строит exclusive offset и записывает по одному 32-битному слову на грань. Рендер читает этот storage buffer и счётчик `drawIndirect` внутри GPU. [Протокол и CPU профиль](FREEZE.md) · [Буферы и ограничения](BUFFER-ABI.md)

Matched TS использует тот же формат compact faces и шейдер. Greedy TS и scalar V05 выдают эквивалентную поверхность, объединяя часть прямоугольников. Для них отдельно учитывается число треугольников. Readback возвращает резервированную часть compact buffer, декодирует вершины и загружает их обратно. Все четыре сравнения используют общую камеру, viewport и штучный draw первого чанка с последующей отрисовкой пакета.

## Корректность

Edge на Nvidia Blackwell прошёл 23 случая, включая side 64, соседние mixed32 чанки, пустые и halo-only входы, неоднородный AO и точные границы capacity. Fixed masks, status и unit words совпали с TS, raster resident совпал с compact draw CPU. H23 независимо проверил фактическую поверхность, материал, AO, нормали, winding, границы и отсутствие повторов.

Настоящая правка изменила halo соседа после submit и до попытки публикации. Guard отклонил завершённый stale результат и отдельное несоответствие generation, актуальная замена выдала ровно один draw. WebGPU validation отклонил размер буфера сверх лимита. После `GPUDevice.destroy()` запрос readback завершился `AbortError`, а публикация GPU была отклонена. CPU/WebGL2 fallback действительно нарисовал геометрию в Edge и Firefox. Firefox 142 возвращал null adapter. [Edge correctness](results/smoke/summary.json) · [Firefox](results/firefox/summary.json)

## Результаты

Edge 158, Windows, NVIDIA Blackwell. Chromium сообщил, что параметр `powerPreference` на Windows игнорируется. Поведение второго адаптера остаётся непроверенным. Основная серия заняла 241 с. Из 2 800 записей завершились 2 730, остальные 70 были заранее исключены как расширенный readback на двух больших пакетах. У resident-пути geometry и status readback равны нулю во всех измерениях. В сравнении получено по 28 warm и 7 cold-job отсчётов на вариант и нагрузку. Cold-job начинается на уже созданном устройстве.

| Нагрузка | Первый draw p50 TS unit / GPU, мс | Парный выигрыш первого draw | Полный draw p50 TS unit / GPU, мс | Peak GPU logical, МБ |
|---|---:|---:|---:|---:|
| Mixed 16³×16 | 2,97 / 3,03 | 1,01× | 8,91 / 7,91 | 2,51 |
| Mixed 32³×4 | 3,93 / 2,91 | 1,37× | 9,99 / 6,34 | 4,14 |
| Mixed 32³×16 | 3,89 / 3,09 | 1,33× | 23,23 / 8,47 | 14,21 |
| Mixed 32³×64 | 4,04 / 3,45 | 1,23× | 73,67 / 17,42 | 54,49 |
| Mixed 64³×1 | 11,09 / 3,25 | 3,42× | 11,09 / 3,25 | 7,42 |
| Mixed 64³×4 | 10,95 / 3,55 | 3,35× | 39,02 / 7,57 | 27,33 |
| Mixed 64³×16 | 11,22 / 3,34 | 3,51× | 137,59 / 9,85 | 106,97 |
| H24 seam bricks 8³ | 2,97 / 2,97 | 1,00× | 6,00 / 6,95 | 0,90 |

Порог 1,25× по первому draw подтверждён для соседних batch 4 и 16 на Mixed 32³ и 64³. У 32³×64 первый draw ниже порога, хотя полный пакет ускорился более чем в четыре раза по pooled p50. Сетка 64³×64 оценена в 425,51 МБ и отклонена preflight при лимите 128 МиБ. 16³×64 проверен на вместимость, время выполнения в этой серии не измерялось.

На Mixed 32³×4 полный draw занял 32,58 мс у TS greedy, 21,18 мс у scalar V05, 6,34 мс у GPU resident и 45,43 мс у readback с CPU-эмиссией. В readback-варианте на CPU возвращалось 1,62 МБ зарезервированной геометрии. Unit output сформировал в 1,66× больше треугольников, чем greedy. На solid 32³×16 отношение достигло 1 024×, поэтому выигрыша готовности здесь недостаточно для выбора unit representation. На Mixed 64³×16 логический GPU пик оказался в 25,53× больше matched TS unit upload. Эти байты описывают бюджеты буферов и целей рендера, потребление физической VRAM отдельно не измерялось.

| Операция | Что показал эксперимент |
|---|---|
| Fixed exposure, material и corner AO | GPU timestamp одного чанка Mixed 64³ показывает 0,033 мс классификации. С подготовкой и fence полный fixed wall p50 был 3,38 мс на GPU против 3,06 мс matched TS. Во всех пяти fixed конфигурациях TS имел меньшую wall p50. |
| Count, exclusive scan и emit | На том же чанке два scan-pass заняли 0,007 и 0,006 мс, emit 0,005 мс, draw 0,038 мс по GPU timestamp. Один timestamp cut диагностический. |
| Resident draw | Совмещённый encoder выдержал zero-readback gate. Выигрыш готовности наблюдался на крупных mixed chunks и зависел от памяти, размера пакета и состава поверхности. |
| Readback и CPU emission | Синхронизация, возврат запаса и расширение unit faces дали худший полный p50 на всех поддерживаемых строках. |

Ввод измерялся отдельным доверенным KeyD, запускающим matched действие. На Mixed 32³×4 input→draw fence p95 составил 5,66 мс у TS и 4,50 мс у resident. С четырьмя draw проходами получены 5,23 и 4,49 мс. По 28 событий на ячейку, показатели exploratory. Время физического предъявления, конкурентный игровой ввод и H27 regression gate ещё требуют отдельной проверки. Для H24 seam-brick matched CPU остаётся разумным путём. H24 coalesced оценивал отдельные snapshots dirty chunks в исследовательском render path. [Сводка и ресурсные метрики](results/summary.json) · [График завершения пакета](results/completion.png) · [Решение](results/decision.json)

## Воспроизведение

Используются Node 24, установленные зависимости репозитория и Edge. Проверенный H23 scalar V05 включён вместе с JS-обвязкой и SHA-256. Бинарный контроль может использовать исходный H23 build с тем же SHA.

```powershell
node research/h32/profile.mjs
node research/h32/browser.mjs --smoke
node research/h32/browser.mjs --pilot --wasm research/h32/results/scalar
node research/h32/browser.mjs --main --wasm research/h32/results/scalar
node research/h32/browser.mjs --fixed
node research/h32/browser.mjs --input
node research/h32/archive.mjs --verify
node research/h32/summarize.mjs
python research/h32/plot.py
```

Для Firefox используется флаг `--browser firefox`. При отдельной поставке Playwright добавляется `--executable <path-to-firefox>`. Выход контрольных запусков сохраняется под `artifacts/research/h32`. Числа этого отчёта воспроизводятся по [архиву main](results/main/trials.ndjson.gz), [архиву fixed](results/fixed/trials.ndjson.gz), [архиву input](results/input/trials.ndjson.gz) и [манифесту](results/sha256.json).
