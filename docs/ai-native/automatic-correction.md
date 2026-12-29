# Автоматическая коррекция наплечника

По умолчанию локальный учебный пример использует [black-gold-knight](../../examples/character/public/characters/black-gold-knight.json) из Character Example. Эталон — фронтальный силуэт этого рецепта в покое, полученный в начале прогона. Хеш канонического экспорта Studio закреплён в [инструменте](../../scripts/ai-native/correction-cli.mjs). Для второго профиля нужен штатный рыцарь PathOfBydlo. Оба профиля работают вне корпуса SPEC-22.

## Запуск из корня Voxkera

Нужны Node.js 24+, зависимости рабочего пространства и Chromium с системными библиотеками. Для уже установленного совместимого браузера можно задать `TOWER_CHROME`.

```sh
npm ci
npm run build:pkgs
npm --workspace @voxkera/example-character run build
npx playwright install chromium

node --import tsx scripts/ai-native/correction-cli.mjs --out artifacts/ai-native/correction/narrow
```

Выберите **новый** выходной каталог для каждого запуска. Внутри него откройте `summary.json`. Поля `before.evidence.neutral` и `after.evidence.neutral` указывают на реальные кадры до и после, `silhouette` — на маски. Пути отсчитываются от каталога отчёта. В `journal` есть команды, исходные и итоговые SHA-256, замеры и кадры кандидатов, включая отклонённые. Каждый [review](render-review.md) этого рыцаря снимает 27 кадров и проверяет трансформации и крепления. Полный запуск может занять несколько минут.

`asset.json` содержит последнюю принятую версию. `knight.review-project.json` открывается в Studio с историей попыток. Статус проекта остаётся `notReviewed`, поле `humanApproval` — `notEvaluated`. Окончательное решение принимает человек.

## Что измеряется

Перед первым замером инструмент сужает на два вокселя три верхние ступени `left-pauldron` в копии. Нижняя пластина сохраняет габарит и масштаб. Вторая сторона частично скрыта мечом. Из [плана рендера](../../scripts/ai-native/review-plan.mjs) используется фронтальная чёрно-белая маска 512×512. Камера и хеш профиля должны совпадать с эталоном. Пиксель с красным каналом ниже 128 считается частью силуэта.

В прямоугольнике `128 ≤ x < 160, 188 ≤ y < 216` от левого верхнего угла считаются недостающие и лишние пиксели. Их сумма — ошибка XOR. Цель — ноль. При однозначном знаке ошибки [цикл](../../scripts/ai-native/correction.mjs) предлагает изменить только `max[0]` у фигур 1, 2, 3 на один воксель за шаг. Он проверяет исходный хеш и точный состав трёх команд `set-box-bounds`. Studio применяет их к отдельной копии с обычными проверками схемы, бюджета и компиляции. Только строгое уменьшение ошибки при нуле отличий вне области позволяет заменить текущую версию. При конфликте с ручной правкой кандидат теряет силу.

По [SPEC-05](../voxkera_ai_native_spec/05_REFERENCE_TO_ASSET_PIPELINE.md) предусмотрены три попытки на этап, восемь на объект и остановка после двух попыток подряд без прогресса. Пустые, отклонённые и неизменяющие команды расходуют попытку. Устаревший хеш не расходует её. Недоступная операция или неоднозначная маска останавливает цикл сразу. CLI создаёт новый проект с одним этапом, поэтому для него первым достигается лимит этапа.

## Контрольные прогоны

```sh
node --import tsx scripts/ai-native/correction-cli.mjs --scenario control --out artifacts/ai-native/correction/control
node --import tsx scripts/ai-native/correction-cli.mjs --scenario regression --out artifacts/ai-native/correction/regression
```

- `narrow` исправляет дефект. В локальном прогоне ошибка снижалась со 146 до 82 и затем до 0 пикселей.
- `control` оставляет исходный рецепт без правок и без расхода попыток.
- `regression` намеренно сужает плечо ещё сильнее. Обе попытки дают 205 вместо 146 пикселей. Итоговый хеш совпадает с хешем испорченного входа, причина остановки — `NoProgress`.

Код выхода 0 означает достижение цели маски, 2 — `needs-input` (ожидается для `regression`), 1 — ошибка запуска или подготовки. Число пикселей может зависеть от рендерера. Совпадение силуэта в одном ракурсе не доказывает сходство с внешним изображением, качество анимации, цвет, отсутствие пересечений или пригодность к игровой роли. Произвольные рецепты, внешние референсы и запись в PathOfBydlo в этом примере не поддерживаются.

```sh
node --import tsx tests/smoke-correction.ts
node --import tsx tests/smoke-correction-browser.mjs artifacts/ai-native/correction
```

Первый тест проверяет правила и транзакции Studio с синтетическими масками. Второй независимо пересчитывает разницу PNG трёх прогонов и открывает их проекты. Без аргумента он сам запускает все три сценария в новом каталоге.

## Игровой рыцарь и бой в «Ледяном дозоре»

Для PathOfBydlo на ревизии `3096967` укажите путь к корню игры в `ARPG_ROOT`. В обоих проектах должны быть установлены зависимости. После сборки примера Character выполните из корня Voxkera следующий сценарий. Если системные библиотеки Chromium лежат в отдельном каталоге, предварительно добавьте его в `LD_LIBRARY_PATH`.

```sh
set -e
game="$(cd "${ARPG_ROOT:?Set ARPG_ROOT to PathOfBydlo}" && pwd)"
knight="$game/assets/characters/knight.json"
out="$PWD/artifacts/ai-native/correction/game-knight"
node --import tsx scripts/ai-native/correction-cli.mjs --knight "$knight" --out "$out"
node --import tsx tests/smoke-correction-browser.mjs "$out" "$knight"
cd "$game"
echo '{"title":"Ледяной дозор","seed":42,"theme":"glacier","encounterCount":3,"packSize":3,"maxBudget":80}' |
  node_modules/.bin/tsx scripts/generate-dungeon.ts > "$out/dungeon.json" 2> "$out/level.json"
node_modules/.bin/tsx scripts/knight-asset-review.ts "$out/asset.json" --dungeon "$out/dungeon.json" --capture "$out/combat"
node --input-type=module - "$out" <<'JS'
import assert from 'node:assert/strict';
import fs from 'node:fs';
const read = name => JSON.parse(fs.readFileSync(process.argv[2] + '/' + name));
const fight = read('combat/report.json');
assert.equal(fight.ok, true);
assert.equal(fight.sha256, read('summary.json').after.hash);
assert.equal(fight.evidence.dungeonRevisionHash, read('level.json').dungeonRevisionHash);
JS
```

В игровом рецепте 23 части и 12 клипов. Профиль `shoulder-rest-v1` снимает два фронтальных кадра и контрольную позу в три четверти с креплениями. Для левого наплечника используется область `140 ≤ x < 215, 160 ≤ y < 240`. Обычная команда `asset review` сохраняет полную матрицу поз. Если изменилась каноническая версия модели, команда остановится до съёмки. Сначала проверьте номера фигур, область маски и габариты.

В контрольном прогоне ошибка составила 192, 96 и 0 пикселей. Экспорт совпал с канонической версией исходного рыцаря после загрузки в Studio. Исходный файл игры и канонический экспорт имеют разное форматирование. Игра получила именно экспорт, что проверено по SHA-256. На тиках 26 и 57 произошли удар и получение урона. Проверяли восстановление заранее внесённого дефекта и одну схватку у входа. Генерация модели из произвольного рисунка и прохождение всего подземелья в этот тест не входят.
