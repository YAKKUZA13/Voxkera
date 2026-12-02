# H17. Совместимость браузеров и последовательный fallback

H17 проверяет совместимость production-сборки `@arv/threads@0.2.0` в разных браузерах и работу последовательного fallback при недоступности общих потоков. Используются исходники, статический адаптер сборки и независимый эталон H10. [План экспериментов](../../arv-threads-experiments.md) · [H10](../h10/README.md)

## Результаты

На Windows прошли 19 из 20 сочетаний браузера и профиля. Одно сочетание получило `unsupported` для ARV и прошло проверку последовательного fallback. Расхождений с эталоном нет. [Сырые данные](results/trials.json.gz) · [Сводка](results/summary.json) · [Хеши сборки](results/build.json)

| Браузер | Версия | SAB и Atomics при изоляции | Workers/SAB | Compiled ARV |
|---|---|---|---|---|
| Microsoft Edge / Chromium | 158.0.4370.45 | Да, `waitAsync` доступен | `pass` | `pass` |
| Штатный Mozilla Firefox | 161.0 | Да, `waitAsync` доступен | `pass` | `pass` |
| Playwright Firefox / Gecko | 142.0.1, rev 1495 | Да, `waitAsync` отсутствует | `pass` | `unsupported`, выбран scalar |
| Playwright WebKit / Windows | 26.0, rev 2215 | Да, `waitAsync` доступен | `pass` | `pass` |

В изолированном профиле с разрешённым запуском workers основной поток и module worker были изолированы во всех четырёх браузерах. SAB передавался в worker, атомарное изменение счётчика было видно на странице. В профилях без обоих заголовков и с одним из них изоляция отсутствовала. Обычный module worker открывался, SAB отсутствовал, оба потоковых запроса переключались на scalar с причиной `requires-cross-origin-isolation`. При запрете workers с помощью CSP страница оставалась изолированной, handshake завершался отказом, а потоковые запросы переходили на scalar. Для старого Gecko проверка возможностей ARV явно указывала на отсутствие `Atomics.waitAsync`. В каждом отрицательном профиле список HTTP-запросов подтверждает, что ресурсы отклонённых бэкендов не загрузились.

Во всех четырёх браузерах `COEP: require-corp` заблокировал PNG с другого origin без разрешающего заголовка. PNG с `CORP: cross-origin` загружался во всех профилях. Без COEP загружались обе картинки. Для включения COEP в Voxkera нужно отдельно проверить заголовки внешних ресурсов приложения.

Стенд проверил 3 120 запусков пакета по контрольным суммам, включая 2 400 измеренных. На первом и последнем пакете каждого сценария проверено 5 990 400 числовых значений. На первом и прогретых больших пакетах ARV использовал двух реальных workers в Edge, штатном Firefox и Playwright WebKit.

| Браузер | Scalar, p50 / p95, мс | Workers/SAB, p50 / p95, мс | ARV, p50 / p95, мс | Запуск пула ARV, мс |
|---|---:|---:|---:|---:|
| Microsoft Edge | 1,120 / 1,210 | 0,635 / 0,730 | 0,780 / 2,250 | 30,250 |
| Штатный Mozilla Firefox | 1,180 / 1,220 | 0,640 / 0,760 | 0,900 / 1,160 | 26,240 |
| Playwright Firefox | 1,120 / 1,240 | 0,660 / 0,860 | — | — |
| Playwright WebKit | 1,120 / 1,200 | 15,240 / 15,960 | 15,240 / 30,760 | 87,080 |

Таблица относится к 8 192 записям, 24 шагам и профилю с двумя заголовками. Конкретная Windows-сборка Playwright WebKit выдала около 15 мс на оба потоковых бэкенда при 1,12 мс у scalar. Это диагностический замер из 20 прогретых пакетов в одном браузерном контексте на строку. Варианты с fallback и первый пакет приведены в сводке. Итоговый прогон выполнен 2 декабря 2026 года в 15:32:25–15:32:42 по Москве в отдельном окне без замеров других экспериментов. [Данные по пакетам и браузерным окнам](results/trials.json.gz)

| Устройство или продукт | Статус | Причина |
|---|---|---|
| Google Chrome desktop | `not-run` | В PATH и стандартных каталогах установка не найдена. Chromium покрыт через Edge. |
| Windows Edge WebView2 | `not-run` | Runtime 158.0.4370.45 установлен, WinForms-хост собран. Windows Application Control заблокировал запуск хоста до навигации. |
| macOS Safari | `not-run` | Нет доступной системы macOS с Safari. |
| iOS Safari и WKWebView | `not-run` | Нет доступного устройства iOS и хоста WKWebView. |
| Android Chrome и Android WebView | `not-run` | Нет доступного устройства и `adb`. |

Результат Playwright WebKit относится к его сборке для Windows. Выводы для Safari, WKWebView и Android WebView требуют прогона на соответствующих системах. [Инвентаризация окружения](results/inventory.json) · [Как Playwright поставляет браузеры](https://playwright.dev/docs/browsers)

## Протокол

- Windows 11 Pro x64, сборка 26200, Intel Core Ultra 9 275HX, Node 26.13.0. Браузеры запущены headless без подмены платформы. Для каждого профиля заголовков Playwright открывает новый контекст, geckodriver создаёт отдельную сессию штатного Firefox.
- Одна и та же страница и сборка обслуживаются по `http://127.0.0.1`. Пять профилей проверяют оба заголовка, отсутствие обоих, только COOP, только COEP и оба заголовка с запретом workers через `Content-Security-Policy: worker-src 'none'`. Изолированный профиль использует `Cross-Origin-Opener-Policy: same-origin` и `Cross-Origin-Embedder-Policy: require-corp`.
- Стенд считывает `isSecureContext`, `crossOriginIsolated`, доступность SAB, Atomics и `Atomics.waitAsync`. Обычный module worker проходит handshake. В изолированном профиле он получает реальный SAB и меняет общий атомарный счётчик с 0 до 7. Страница читает это значение после ответа. Для ARV стенд отдельно проверяет запросы собранного модуля, heap, реального worker runtime и таблицы регистрации.
- Страница запрашивает две одинаковые PNG у второго локального origin на другом порту. Один ответ содержит `Cross-Origin-Resource-Policy: cross-origin`, другой идёт без разрешающего заголовка. Зафиксирован результат загрузки обеих картинок.
- Пакеты используют 128 записей с одним шагом (`seed=17`) и 8192 записи с 24 шагами (`seed=29`). В каждом пакете по два логических диапазона. Для исходного последовательного режима, Workers/SAB и ARV проверяются контрольные суммы обоих диапазонов для первого пакета, пяти прогревочных и 20 измеряемых. На первом и последнем пакете проверяются все шесть чисел всех записей. Снимок последнего пакета хешируется как little-endian float64, проверка сырых данных независимо пересчитывает его из эталона H10.
- Для потоковых вариантов измеряются открытие пула с загрузкой модулей, подготовка fixture и задержка от отправки пакета до доступности результата. Снимок и работа эталона исключены из таймера. P50 и p95 рассчитаны ближайшим рангом. Серия предназначена для проверки совместимости и даёт ориентир задержки в данной среде.

## Воспроизведение

Из корня репозитория в PowerShell

```powershell
Push-Location research/h10
npm ci --legacy-peer-deps
npm run build
Pop-Location

./research/h17/setup-browsers.ps1
$env:PLAYWRIGHT_BROWSERS_PATH = (Resolve-Path 'research/h17/artifacts/browser-builds').Path
$firefox = (Resolve-Path 'research/h17/artifacts/firefox-stock/core/firefox.exe').Path
$driver = (Resolve-Path 'research/h17/artifacts/firefox-stock/geckodriver.exe').Path
node research/h17/measure.mjs --browsers=edge,playwright-firefox,playwright-webkit,firefox `
  "--firefox=$firefox" "--geckodriver=$driver" --tag=repeat
node research/h17/verify.mjs research/h17/results/trials.json.gz
```

Команда сборки требует возможности использовать именованный канал TypeScript на Windows. Локальный `setup-browsers.ps1` скачивает закреплённые сборки, проверяет SHA256 и дополнительно подписи Mozilla. Исполняемые файлы Firefox извлекаются из официального архива в игнорируемый каталог. Прямое извлечение ZIP через .NET использовано после зависания распаковщика Playwright 1.56.1 на этом хосте. [Сборки Playwright](https://playwright.dev/docs/browsers) · [Firefox 161.0 и SHA256SUMS](https://archive.mozilla.org/pub/firefox/releases/161.0/) · [geckodriver 0.37.1](https://github.com/mozilla/geckodriver/releases/tag/v0.37.1)

На Windows с доступным WebView2 Runtime и разрешением на запуск локального приложения тот же стенд можно открыть в настоящем WinForms WebView2. Хост использует SDK 1.0.4370.26, принимает URL и отдельный каталог профиля, завершает работу после отправки отчёта. [Документация Microsoft](https://learn.microsoft.com/en-us/microsoft-edge/webview2/get-started/winforms)

```powershell
./research/h17/setup-browsers.ps1 -Target webview2
$webViewHost = ./research/h17/build-webview2.ps1
node research/h17/measure.mjs --browsers=windows-webview2 "--webview2=$webViewHost" --tag=webview2
```
