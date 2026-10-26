# Публикация Voxkera в npm и RTS на GitHub Pages

Публикация и деплой в этой сессии не выполнялись. Шесть библиотек пока имеют `private: true`, `UNLICENSED`; root и character example должны оставаться private. Подготовлены release helper, переключение dependency transport в Tower и Pages workflow.

## 1. Учётная запись и лицензия

Нужны права на npm scope `@voxkera`: собственный username `voxkera` или организация с этим именем. Доступность имени здесь не предполагается. Если этот scope недоступен, потребуется согласованно переименовать packages, internal dependencies и imports в обоих репозиториях.

Включите 2FA в npm. Для первой ручной публикации используйте `npm login`; токен в исходники и Pages workflow не требуется. Прямой public publish требует 2FA либо соответствующий granular token. Источник: [npm scoped publishing](https://docs.npmjs.com/creating-and-publishing-scoped-public-packages/).

Выберите лицензию для своего кода и создайте полный `LICENSE` в корне Voxkera с корректными copyright holders. Ниже **MIT — пример, а не уже выбранная лицензия**. Release helper копирует предоставленный текст, не придумывает правообладателя и не выбирает лицензию автоматически.

## 2. Подготовить локальный релиз

```powershell
Set-Location D:\projeckt\Voxkera
npm.cmd ci

# Сначала посмотреть план без записи:
npm.cmd run release:prepare -- --version 0.1.0 --license MIT --license-file LICENSE --repository https://github.com/YOUR_ACCOUNT/Voxkera --dry-run

# После создания выбранного LICENSE и подстановки настоящего repository URL:
npm.cmd run release:prepare -- --version 0.1.0 --license MIT --license-file LICENSE --repository https://github.com/YOUR_ACCOUNT/Voxkera
npm.cmd run ci
npm.cmd run smoke:browser
```

Helper устанавливает `private: false` и `publishConfig.access: public` только шести библиотекам, синхронизирует версии и internal dependencies, добавляет license/repository metadata и обновляет lockfile. Root и example сохраняют `private: true`. Ничего не публикуется.

`0.1.0` — пример первого registry release. Убедитесь, что выбранная версия ещё не опубликована; использованную npm version нельзя переиспользовать. При следующем изменении задайте новую версию, например `0.1.1`. Старые vendored tarballs в Tower не перезаписывайте.

Просмотрите diff, package file lists и API. README screenshots находятся вне library package files и не раздувают npm tarballs. Babylon остаётся peer dependency 7.54.3, не включается в bundle движка.

## 3. Опубликовать шесть пакетов по порядку

Из корня Voxkera:

```powershell
npm.cmd login --registry=https://registry.npmjs.org/
npm.cmd whoami --registry=https://registry.npmjs.org/

$packages = @(
  '@voxkera/engine-recipe',
  '@voxkera/engine-terrain',
  '@voxkera/engine-scene',
  '@voxkera/voxel-core',
  '@voxkera/voxel-babylon',
  '@voxkera/scene-babylon'
)

# Просмотр содержимого, без публикации:
foreach ($p in $packages) {
  npm.cmd publish --workspace $p --access public --dry-run
  if ($LASTEXITCODE -ne 0) { throw "Dry run failed: $p" }
}

# Это уже настоящая публикация; выполняет владелец npm account:
foreach ($p in $packages) {
  npm.cmd publish --workspace $p --access public
  if ($LASTEXITCODE -ne 0) { throw "Publish failed: $p" }
}

npm.cmd view @voxkera/voxel-babylon@0.1.0 version peerDependencies --json
```

Не используйте массовую публикацию всех workspaces: example не является распространяемой библиотекой. В случае частичной публикации не меняйте исходники под уже использованной версией; продолжите оставшиеся пакеты либо подготовьте согласованный следующий release.

Если выбрана prerelease-версия вроде `0.1.1-rc.0`, явно укажите dist-tag, например `--tag next`, и в dry run, и в настоящей публикации. Для стабильного `0.1.0` команды выше используют стандартный `latest`.

Для последующих автоматических releases можно настроить [npm trusted publishing через OIDC](https://docs.npmjs.com/trusted-publishers/) для каждого пакета и отдельного GitHub release workflow. Текущие Node 24/npm 11.6.2 удовлетворяют минимальным требованиям OIDC; стандартный CI намеренно не публикует. Pages build читает public npm dependencies без publish token.

## 4. Подключить registry release в Tower

После того как **все шесть** пакетов доступны:

```powershell
Set-Location D:\projeckt\Tower
npm.cmd run engine:source -- registry --version 0.1.0 --dry-run
npm.cmd run engine:source -- registry --version 0.1.0
npm.cmd run typecheck
npm.cmd run smoke:rts
npm.cmd run smoke:engine:consumer
npm.cmd run build:pages
```

Переключатель сначала проверяет наличие всех шести версий в npm. Затем заменяет `file:*.tgz` на точные registry versions в root/client/shared/lab manifests, выполняет install и проверяет lockfile/установленные пакеты. `check:engine` принимает оба transport, запрещая source links, deep imports и смешанные версии. В consumer smoke устанавливается именно выбранный transport.

Вернуться к vendored artifacts:

```powershell
npm.cmd run engine:source -- vendor
```

Registry installation до настоящей публикации не выполнялась: она требует существования ваших public packages. Проверены текущий tarball transport и dry-run плана переключения.

## 5. GitHub Pages

**npm publication не обязательна для Pages.** Текущий Tower уже собирается из committed `vendor/voxkera/*.tgz` и lockfile. Если выбираете этот вариант, добавьте vendor archives в Git; одного локального node_modules недостаточно. После registry switch зафиксируйте изменённые manifests и lockfile.

В GitHub репозитории Tower выберите **Settings → Pages → Build and deployment → Source: GitHub Actions**. Workflow `.github/workflows/pages.yml` собирает и загружает `client/dist`, затем выполняет Pages deploy при push в `main` либо ручном запуске.

`actions/configure-pages` передаёт base path репозитория в `TOWER_BASE`. Для `https://USER.github.io/Tower/` получится `/Tower/`; для корневого сайта или custom domain — `/`. Это соответствует [Vite Pages configuration](https://vite.dev/guide/static-deploy.html#github-pages). Deploy job использует [необходимые Pages permissions/environment](https://docs.github.com/en/pages/getting-started-with-github-pages/using-custom-workflows-with-github-pages).

Локальная проверка такой же сборки:

```powershell
$env:TOWER_BASE = '/tower-test/'
npm.cmd run build:pages
npm.cmd run smoke:pages
Remove-Item Env:TOWER_BASE
```

Pages mode запускает гостевую RTS без API restore, убирает server-only входы из навигации и учитывает base path для catalog/recipe assets. Открывайте сам корень опубликованного сайта; `?demo=rts` больше не обязателен. `?map=rts-3p-trident` и `?map=rts-4p-quadrants` выбирают другие карты.

Проверено production browser smoke под строгим `/tower-test/` static server: все три карты, видимые canvas pixels, отсутствие login/backend requests, правильные catalog/recipe paths и отсутствие console/network errors. Нормальная локальная/full-stack сборка сохраняет прежний режим. Экономика, combat, AI и правила RTS не менялись.

GitHub Pages обслуживает статику; Fastify, PostgreSQL, Redis и multiplayer backend туда не деплоятся. Для сетевых режимов нужен отдельный backend и HTTPS/WSS origins. Удалённый Pages deploy здесь не запускался.
