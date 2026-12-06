# H29 — Instancing vs Batching

## Решение

**`opt-in` для стандартного instancing повторяющейся opaque-геометрии вместо массового клонирования штатных `CharacterTemplate`.** При 1 000 Owl p95 кадра снизился с 23,7 до 7,1 мс, при 10 000 с 216,7 до 13,3 мс. Медианы парных ускорений составили 3,34× и 16,17×, обе серии выиграли 7 из 7 блоков. Результат относится к готовой геометрии, индивидуальному picking и обновлениям yaw. Выпуск требует проверки H27 на реальном игровом сценарии, ресурсов H31 и публичного fallback. Сам H27 W3 уже использует native instancing. [Парные данные и вторичный контроль](results/analysis.json)

**`opt-in` на проверку для почти уникальных opaque-объектов с редкими обновлениями.** При 900 геометриях на 1 000 объектов, 25% visibility и 10% dirty dynamic merge снизил p95 кадра с 15,8 до 7,1 мс относительно standard instances, 2,23× и 7 из 7 блоков. Логические GL-буферы выросли с 52,31 до 61,13 MiB. Суммарный payload готовых входов и CPU staging достиг 92,42 MiB. Дальнейший допуск зависит от H31 и H27. [Основные данные](results/runs/primary/trials.ndjson.gz) · [Буферы и upload](results/runs/counts/trials.ndjson.gz)

**`inconclusive` для порога перехода на hybrid.** При 10 000 повторяющихся объектов zone/group hybrid дал 7,1 мс p95 против 13,3 мс у standard instances, 1,87× и 7 из 7. Логические GL-буферы выросли с 0,37 до 10,32 MiB. При 5 000 выигрыш по кадру исчез, а hybrid удерживал 4,99 MiB против 0,24 MiB. Для порога переключения нужны соседние размеры с выигрышем. [Парные данные](results/analysis.json)

**`reject` для глобальной замены на thin или merge.** Global thin при 10 000 уменьшил CPU submission относительно standard instances, а p95 кадра вырос с 13,3 до 138,8 мс. Он отправлял 20,88 млн индексов за медианный кадр вместо 5,26 млн. Dynamic merge при 50% и 100% dirty в mixed-сцене проиграл по общему времени обновления и CPU render. Штатный путь остаётся fallback для материалов, анимации, LOD и направлений picking за пределами проверенного контракта. [Карта эффектов](results/break-even.png)

## Карта применимости

Значения в столбце p95 — медианы семи независимых p95, рассчитанных по 48 прогретым кадрам. Ускорение — отдельная медиана семи отношений контроль/кандидат. В строках с одной геометрией контроль `stock` использует `CharacterTemplate.instantiate`. В строках с производным geometry diversity контроль `instance` использует Babylon `InstancedMesh`. [Все 119 сочетаний, хвосты, выигрыши блоков и причины отказов](results/analysis.json)

| Сценарий | Кандидат и контроль | CPU draw p95, мс | Frame p95, мс | Стоимость |
| --- | --- | ---: | ---: | --- |
| N=100, G1 | instance от stock | 1,30 → 0,30 | 7,10 → 7,10 | CPU-выигрыш уже есть, заметный выигрыш кадра начинается в проверенных N=1 000–10 000 |
| N=1 000, G1 | instance от stock | 9,40 → 0,40 | 23,70 → 7,10 | 3 095 → 5 draw calls за медианный кадр |
| N=5 000, G1 | instance от stock | 41,60 → 0,90 | 110,80 → 7,10 | Статический и динамический merge выходят за лимит геометрии |
| N=10 000, G1 | hybrid от instance | 1,90 → 1,10 | 13,30 → 7,10 | 5 → 270 draw calls, 0,37 → 10,32 MiB GL. P95 GPU query 1,76 → 6,28 мс в отдельном профиле |
| N=1 000, G10/M1, 25% visible, 10% dirty | dynamic merge от instance | 0,70 → 0,60 | 7,10 → 7,10 | CPU ratio 1,17× ниже gate |
| N=1 000, G100/M1, тот же цикл | dynamic merge от instance | 2,20 → 0,60 | 7,40 → 7,10 | CPU ratio 3,50×, 7/7. GL 5,97 → 61,13 MiB |
| N=1 000, G900/M1, тот же цикл | dynamic merge от instance | 5,30 → 0,70 | 15,80 → 7,10 | Draws 1 375 → 30, GPU query p95 14,59 → 0,64 мс |
| Mixed G10/M4, 5% / 25% / 95% visible, 10% dirty | dynamic merge от instance | 1,50 → 1,10 / 1,50 → 1,20 / 1,70 → 2,00 | ≈7,1 при всех трёх долях | CPU ratios 1,45× / 1,27× / 0,80×. При 95% batch отправлял 320 draws против 200 |
| Mixed G10/M4, 25% visible, 1% / 50% / 100% dirty | dynamic merge от instance | 1,60 → 0,70 / 1,70 → 2,00 / 1,50 → 2,80 | 7,10 → 7,10 / 7,60 → 11,00 / 11,10 → 16,20 | 0,32 / 15,93 / 31,86 MiB dirty ranges за p95 кадр |
| Распределённая сцена, N=1 000 / 5 000, 1% dirty | hybrid от instance | 1,50 → 0,60 / unsupported | 7,10 → 7,10 / unsupported | В обоих размерах все строки rare в g/m/zone. При N=5 000 сработал preflight 128 MiB |

Static merge подходит для неизменных transform и отдельной проверки цены перестроения. На `updates-0`, G10/M4, создание batch заняло 162,9 мс p50, rebuild после создания 154,8 мс, GL 57,33 MiB. Mixed dynamic merge при 100% dirty тратил 12,3 мс p95 на обновление против 0,40 мс у instances, хотя отдельный GPU query p95 был ниже, 2,41 против 3,70 мс. Это разная работа CPU/GPU, и решение опирается на полное время кадра. [Метрики стадий и GPU](results/analysis.json)

Для группировки hybrid использует сочетание geometry/material/zone. Группа от четырёх повторов получает thin, редкие объекты идут в static merge при стабильных transform или dynamic merge для выбранного цикла обновлений. Native instance оставляет более мелкую гранулярность culling. На 5–95% visibility анализ использует реально достигнутые доли и отдельно учитывает отправленные индексы. Модельный эксперимент G10–G900 изменяет affine-форму одного Owl со стабильной топологией. Смена формата, шейдера, topology и платформа за пределами этого профиля требуют собственных измерений. [FREEZE](FREEZE.md) · [Матрица](results/analysis.json)

## Baseline, fixture и контроль результата

- Штатный `CharacterTemplate` создаёт иерархию актёра с Mesh clones и сохраняет shared geometry за шаблоном до последнего владельца. Ready packet извлекает позиции, нормали, цвета и material ranges из того же публичного шаблона. Небольшой фиксированный depth bias для совпадающих частей применён одинаково во всех руках. [Публичный шаблон](../../packages/voxel-babylon/src/character-template.ts) · [Извлечение packet](assets.mjs)
- Источник — `copper-owl` из H27 W3 в фиксированной позе. SHA-256 исходника `af262c8b2e6ad0509de5bebaba8ae6e39493d82239dcd2d976239958c70a0508`. H25 получает те же неизменяемые ID, geometry/material cohorts, матрицы, bounds и seed. `grouping.mjs` SHA `0e4f82d8a8afb07549f323ead5bff88848ec452f9adb062bc459e7866b4f80a9`, контракт SHA `dc67839ed1395ee9b27e0514a891862d26db634d4a5de2d0b342c1074b6923c3`, калибровка камеры SHA `b52c184cfda7217d785539af2c79e2dbe2c73e87cb4c0fe6c1d1a1c2677e0cda`. [H27 W3](../h27/run.mjs#L164) · [Контракт](grouping-contract.json) · [Камера](camera-calibration.mjs)
- Oracle закрыл 30 комбинаций и пять объявленных unsupported. Все 445 ID/depth probes и 74 сравнения растров прошли. Во всех сравнениях максимальная разница RGB равна нулю. Depth fixture проверил порядок перекрытия opaque-моделей, удаление и повторное добавление ID, две смены поколения материала и освобождение владельцев. Scene/light UBO сохранили identity и размеры 208 + 96 байт через оба перехода. После disposal итоговые логические GL-байты и Babylon resources вернулись к исходному нулю. [Финальный oracle](results/runs/oracle/trials.ndjson.gz)
- Предварительные отказы обнаружили три ссылки на thin matrix buffer, ошибку ожидания первой GL-команды в момент Babylon readiness и aliasing `Matrix` после первого native picking. На динамических thin slots используется отдельный `Matrix` на слот. Frozen dirty updates меняют только yaw, центр и uniform scale каждой модели стабильны. Bounds объединяют сферы, охватывающие весь поворот. Телепортация двигает камеру. Для переноса или масштабирования actor потребовался бы новый расчёт bounds. [Первые smoke и calibration](results/runs/smoke-initial/summary.json) · [Первый dirty oracle](results/runs/oracle-picking-initial/summary.json)

## Покрытие и воспроизведение

Исходная ревизия `3cb07cc4ce77b9cdc7df8e22bbf3103071d0fb68`. Физический NVIDIA GeForce RTX 5070 Laptop GPU, Edge 158.0.4370.61, ANGLE D3D11, headless WebGL2 1280×800, DPR 1. Context использует `preserveDrawingBuffer`. Cold setup измеряет новый контекст и layout, GPU driver cache разделялся процессом между испытаниями. H22 pipeline compilation, H30 spawn scheduling и H31 production admission рассматриваются отдельными исследованиями. Browser и GPU за пределами данного окружения — `NOT_RUN`. [Окружение](results/runs/primary/environment.json) · [Параметры, lockfile, resolved dist и bundle](results/runs/primary/config.json)

Primary без GL hooks завершил 623 из 833 проб. Остальные 210 имеют явные причины unsupported. Counts завершил 89 из 119 за 166,4 с, профиль 32 из 42 за 82,6 с. GPU profile разрешил 1 533 из 1 536 запросов, три остались unresolved в `diverse-nearly-unique/instance`. Пробам primary доставлены все 21 доверенное событие на каждое поддерживаемое сочетание. Input p95 описательный. Frame clock и эффект DOM относятся к завершению `scene.render`. [Primary](results/runs/primary/trials.ndjson.gz) · [Counts](results/runs/counts/trials.ndjson.gz) · [GPU profile](results/runs/profile/trials.ndjson.gz)

После остановки в блоке 7 сохранились 806 записей. Анализ использует 805 исходных строк и 28 проб четырёх целых случаев, повторённых в свежем browser process на исходном bundle. Один исходный `scale-5000/hybrid` остался в архиве прерванного запуска. Пауза составила 153,381 с, восстановление заняло 73,9 с. Контроль и кандидаты каждого случая внутри блока принадлежат одному процессу. Порядок 833 проб, идентичность первых 805 строк, SHA исходного runtime/launcher/bundle, совпадение case digests, GPU среды и разбиение блока проверяет офлайн анализатор. [Прерванный raw](results/runs/primary-original/trials.ndjson.gz) · [Восстановление](results/runs/primary/recovery.json) · [Сводка и порядок](results/analysis.json)

Запускать из корня Voxkera с установленными workspace-зависимостями и Microsoft Edge. Браузерные команды используют отдельный локальный GPU-слот и пишут свежие данные в `artifacts/research/h29`.

```powershell
node research/h29/browser.mjs --mode=smoke
node research/h29/browser.mjs --mode=calibration
node research/h29/browser.mjs --mode=oracle
node research/h29/browser.mjs --mode=primary --gl-counters=off
node research/h29/browser.mjs --mode=counts
node research/h29/browser.mjs --mode=profile
```

Офлайн проверка переносимых данных и график. Для графика нужен Matplotlib.

```powershell
New-Item -ItemType Directory -Force artifacts/research/h29 | Out-Null
node research/h29/analyze.mjs --calibration research/h29/results/runs/calibration --oracle research/h29/results/runs/oracle --primary research/h29/results/runs/primary --counts research/h29/results/runs/counts --profile research/h29/results/runs/profile --interrupted research/h29/results/runs/primary-original --bundle research/h29/results/bundle --archived-launcher research/h29/results/launcher-source-before-recovery.mjs --output artifacts/research/h29/independent-analysis.json
python research/h29/plot.py research/h29/results/analysis.json artifacts/research/h29/independent-break-even.png
```

`node --check` прошёл по скриптам стенда, Python AST разобрал код графика. `code-guard --deep` завершился с exit 2. В окружении отсутствовали Ruff, Prettier и конфигурации TypeScript/ESLint для `.mjs` этого каталога. [Протокол и gates](FREEZE.md) · [SHA-256 manifest](results/manifest.sha256)
