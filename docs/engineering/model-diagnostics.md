# P2 · Diagnostics Core

[P3 · Расширенный эксперимент диагностики](../../research/p3-agentic/README.md)

Стенд Character выдаёт один отчёт о завершившейся операции с runtime-моделями. Панель, прямой JS/CDP и WebMCP читают один снимок. Первый сценарий покрывает 16 уникальных вариантов рыцаря и 16 экземпляров общего шаблона на синхронном пути и через Runtime Model Pipeline. [План исследования VOX-14](https://github.com/YAKKUZA13/Voxkera/blob/3ea0ddb/research/vox-14/ROADMAP.md) · [Замеры конвейера P1](runtime-model-pipeline.md) · [Проверка публичного конвейера](runtime-model-api-integration.md)

## Карта телеметрии

В VOX-14 для уникального батча сохранились задержки до обработчика и кадра, суммы стадий и CPU-профили. События отдельных заданий и их очередь отсутствовали. Стенд P1 сохранил `batch.load.input` и отметки начала, принятия результата и готовности на часах страницы. В актуальном конвейере `jobs[].timing` добавляет времена Worker и размеры пакетов. Например, в сохранённом Worker ×2 у `topology-16` ввод пришёл в 2 583,3 мс, обработался в 2 583,6 мс и попал в кадр в 2 596,5 мс по часам страницы. В `shared-16` соответствующие отметки одного из прогонов равны 4 671,3, 4 671,6 и 4 680,0 мс. Связанный `jobs[0].timing` содержит абсолютные `dispatchedAt` и `preparedAt`, а очередь, выполнение и передача записаны как длительности. [VOX-14](https://github.com/YAKKUZA13/Voxkera/blob/b23ff68/research/vox-14/results/local-2026-12-05/reference.json) · [Сырые операции конвейера](evidence/2026-12-05/runtime-model-api/operations.ndjson.gz)

| Поле отчёта v1 | Источник и смысл |
| --- | --- |
| `version`, `operationId`, `revision`, `scenario`, `pipeline`, `outcome` | Версия формата, идентификатор операции, Git SHA и признак грязного дерева на момент сборки, число моделей и способ подготовки. Итоги бывают `completed`, `cancelled` и `failed`. `failure` содержит тип ошибки при неуспехе. |
| `clock`, `timeline` | Отметки в миллисекундах относительно `performance.timeOrigin` страницы. `acceptedAt` фиксируется после создания экземпляров, `readyAt` — на готовом кадре Babylon, `settledAt` — после освобождения ресурсов стенда. |
| `input` | Доверенный `KeyD` из `createModelLoadProbe`. `eventAt` взят из `event.timeStamp`, `handledAt` — на входе в обработчик, `renderedAt` — в первом Babylon-кадре после него. Времена ожидания вычисляются из соответствующих отметок. Запрошенная и наблюдавшаяся фазы отражают положение драйвера при отправке ввода. |
| `longTasks` | Записи `PerformanceObserver` за окно наблюдения прогона. Пустой список при поддерживаемом наблюдателе означает, что он не зарегистрировал ни одной задачи. |
| `queue`, `jobs[].queue` | `RuntimeModelPipeline.status()` в начале и после освобождения ресурсов. Для каждого опубликованного шаблона Worker `dispatchedAt` переводится на часы страницы вычитанием `timeOrigin`. `enqueuedAt` выводится из этой отметки и `queueMs`. |
| `jobs[].preparation` | Длительности компиляции и meshing. `packMs` измеряет упаковку пакета Worker либо разбиение по материалам в синхронном пути. Синхронный путь дополнительно фиксирует время клонирования и границы компиляции на часах страницы. В Worker доступны длительности компиляции. |
| `jobs[].transport` | `inputBytes`, `outputBytes` и оценка полного транспорта через Worker, включая ожидание обработчика сообщения. `receivedAt` — `preparedAt` из API конвейера, приведённый к часам страницы. |
| `jobs[].publication` | CPU submit шаблона, CPU-время спавна и два отдельных ожидания покадровой публикации. `templateReadyAt` и `spawnReadyAt` фиксируют момент, когда стенд получил готовый шаблон и создал связанные экземпляры. |

В синхронном пути очереди Worker и транспорт имеют статус `not-applicable`. У измерений, которые стенд не получил, статус `unavailable`. Измеренный ноль сохраняется как `{"status":"measured","value":0}`. При отмене отчёт содержит уже полученные данные, отдельные элементы `jobs` помечают задания без результата. Готовность кадра с вводом и готовность всего батча измеряются отдельно. Стадии разных заданий Worker могут перекрываться.

## Использование

1. Выполните `npm.cmd run build:pkgs` и `npm.cmd --workspace @voxkera/example-character run dev` из корня репозитория.
2. Откройте Character с параметрами `?model-benchmark=batch&runtime-model-pipeline=worker-2&model-diagnostics=1`. Выберите сценарий и нажмите **Run benchmark**. Для измерения задержки вручную нажмите **D** во время генерации. Автоматический стенд отправляет доверенное нажатие через Playwright.
3. Прочитайте JSON в панели или через `window.__voxkeraModelDiagnostics.get_pipeline_snapshot()`. `get_input_latency()` возвращает проекцию того же снимка с тем же `operationId`. До первой завершённой операции обе функции возвращают `no_operation`.

Параметр `model-diagnostics=read` подключает чтение к существующему benchmark Character и отвечает `diagnostics_disabled` на запросы запуска и профиля через диагностический API. `webmcp=1` регистрирует инструменты в поддерживаемом браузере. В режиме чтения регистрируются только `get_pipeline_snapshot` и `get_input_latency`. При явном включении `model-diagnostics=1` регистрируется `run_benchmark`. `capture_cpu_profile` дополнительно требует подключения CDP-драйвера `__voxkeraModelCpuProfiler`. Он сохраняет сырой профиль на стороне хоста, возвращает ссылку и число сэмплов. Операция и профиль связаны по `operationId`. [Пример драйвера и проверка](../../scripts/smoke-model-diagnostics.mjs)

## Проверки P2

```powershell
npm.cmd ci --no-audit --no-fund
npm.cmd run build:pkgs
npm.cmd --workspace @voxkera/example-character run typecheck
npm.cmd --workspace @voxkera/example-character run build
node scripts/smoke-model-diagnostics.mjs
```

Проверка запускает production-сборку в Chrome. Она сверяет снимки DOM, прямого CDP и нативного WebMCP, выполняет чтение в браузере с отключённым WebMCP, проверяет отказ на дорогие действия в режиме чтения и подтверждает отмену реального Worker-батча, пустые очереди после отмены и следующий успешный запуск. Дополнительно проверяются измеренный ноль, недоступные поля, синхронный и ошибочный исходы, а также CPU-профиль с реальными сэмплами и идентификатором операции. Локальные снимки и профиль появляются в `artifacts/model-diagnostics/`.
