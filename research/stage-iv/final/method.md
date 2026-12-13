# Протокол финальной проверки Stage IV

Архивный браузерный контроль основан на PathOfBydlo `f86fc5a` с ранее сохранённой диагностикой R1. Финальная сборка `a7b57e1` включает R2, R5, R11 и R12. Чистые прогоны используют неизменённые браузерные сборки. Порядок и длительность сценариев заданы в [run.ps1](run.ps1), идентичность проверяется по seed, dungeon hash и входным параметрам каждого блока.

| Метрика | Числитель | Знаменатель и охват |
|---|---|---|
| Transport CPU | Самостоятельное время кодирования в Worker, синхронного `postMessage` и явного декодирования в main | Длительность окна. Clone в архиве имеет нулевые явные encode/decode по реализации и использует измеренное время enqueue. Внутренние копии браузера и доставка по очереди вне числителя. |
| Allocation rate | Сумма `sample.size` из CDP HeapProfiler | Измеренный `profileWindowMs` или более точное указанное окно семплирования. Если архив содержит только длительность игрового окна, сводка помечает прокси. Main и Worker указываются отдельно. |
| Engine-owned capacity | Уникальные CPU Geometry backing stores и массивы, standalone SoA-позы, явная transport arena, логическая ёмкость живых WebGL buffer API | Один и тот же снимок на тике 420. Thin-instance matrix на Babylon Geometry уже учтена по backing identity. Физическая VRAM, текстуры, граф JS-снимков и browser staging вне наблюдаемого охвата. |

Память измеряется отдельным локальным прогоном. [probe-memory.mjs](probe-memory.mjs) сверяет SHA исходных файлов по manifest, подставляет диагностику через единственный якорь `engine.setHardwareScalingLevel(1)` в ответе локального сервера и сохраняет SHA обоих вариантов. На точном тике 420 завершает текущий render submit и затем останавливает рендер, проверяет соответствие пакету Worker с `nextTick=421`, включает CDP GC и измеряет закреплённые владельцы CPU Geometry парсером R12. Сырые данные включают размер и SHA heap snapshot. Сам дамп не сохраняется. Если публикация перескочила тик, наблюдение не переносится на соседний тик. Пропущенная попытка записывается, страница запускается заново. Идентичность сцены и канонической копии снимка проверяется между контролем и кандидатом.

Команды из корня интеграционного checkout Voxkera после сборки и получения сырых игровых данных.

```powershell
node research/stage-iv/final/probe-memory.mjs --baseline-dist=../stage-iv-game-control/apps/web/dist-scalability --candidate-dist=../stage-iv-followup/apps/web/dist-scalability --heap-parser=../r12-game/scripts/geometry-owners-heap.mjs --candidate-flags=bounds=affine,snapshotTransport=transfer,animationPose=borrowed,shaderDefines=reuse,snapshotDecode=share-unchanged,architectureGeometry=typed,pavingResidency=eager
node research/stage-iv/final/summarize.mjs --screen=research/stage-iv/final/s1-s3.json --transport=research/stage-iv/final/s3-metrics.json --allocations=research/stage-iv/final/s3-metrics.json --retained=research/stage-iv/final/s3-retained.json
```

Можно добавить `--input`, `--soak-control` и `--soak-candidate` с путями к исходным JSON. Связанные файлы указываются относительно каталога вывода. Сводка сохраняет собственные выходные файлы и запрещает перезапись входных данных. Парная дельта рассчитывается внутри блока относительно архивного контроля. Неизмеренные составляющие остаются `null`.
