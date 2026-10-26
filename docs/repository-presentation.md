# Оформление GitHub и связь с npm

Репозиторий: [YAKKUZA13/Voxkera](https://github.com/YAKKUZA13/Voxkera). Публичные пакеты находятся в [npm scope @voxkera](https://www.npmjs.com/org/voxkera).

## About на GitHub

На главной странице репозитория откройте шестерёнку рядом с **About** и заполните:

**Description**

```text
Modular TypeScript voxel engine with procedural assets, character animation and Babylon.js adapters.
```

**Website**

```text
https://www.npmjs.com/org/voxkera
```

**Topics**

```text
voxel typescript babylonjs procedural-generation game-engine greedy-meshing character-animation npm monorepo
```

Сохраните настройки. Description, Website и Topics задаются на GitHub отдельно от README и package.json. Для social preview можно загрузить реальный RTS-снимок `docs/media/showcase/rts-overview.png` в **Settings → General → Social preview**, выбрав кадр с видимым полем боя в предпросмотре обрезки.

## Что связывает npm с GitHub

В корневом и шести библиотечных package.json подготовлены `description`, `keywords`, `homepage`, `bugs` и `repository`. У каждой библиотеки `repository.directory` указывает на её папку в monorepo. Эти поля дадут посетителям npm ссылки на исходники, README и Issues после следующей публикации.

На GitHub доступны badges, таблица npm-пакетов и прямые ссылки в README. Раздел **Packages** на GitHub относится к GitHub Packages; для пакетов в npmjs.org используйте эти ссылки и Website. Менять registry или переносить публикацию в GitHub Packages для оформления не требуется.

## Следующий npm-релиз

### Trusted Publisher

Trusted Publisher — отдельная настройка доступа к публикации через OIDC. Для ссылок на npm в README и About она не требуется. Текущий `ci.yml` запускает проверки и ничего не публикует; добавление доверия к этому файлу само по себе не меняет его поведение.

Для будущей автоматизации выделите отдельный release workflow и настройте его точное имя для каждой из шести библиотек. Разрешение `npm stage publish` относится к staged publishing; прямой `npm publish` требует отдельного разрешения. Статус Pending validation и срок первой валидации смотрите в настройках npm. Сохранение такой настройки не означает, что публикация из workflow уже проверена. См. [npm Trusted Publishers](https://docs.npmjs.com/trusted-publishers/).

Для staged publishing нужен npm CLI 11.15.0 или новее; для управления dist-tags через OIDC — npm 11.21.0+ в ветке 11. Текущий CI закреплён на 11.6.2 и остаётся проверочным. Версию CLI для отдельного release workflow следует выбрать с учётом используемых команд. См. [staged publishing](https://docs.npmjs.com/staged-publishing/) и раздел dist-tags в документации Trusted Publishers.

`0.1.0` уже опубликован. Локальные изменения README и metadata попадут в npm при следующей версии, например `0.1.1`. Текущие npm-пакеты и Tower остаются на `0.1.0` до явного обновления.

После проверки и коммита изменений:

```powershell
Set-Location D:\projeckt\Voxkera
npm.cmd run release:prepare -- --version 0.1.1 --license MIT --license-file LICENSE --repository https://github.com/YAKKUZA13/Voxkera
npm.cmd run ci
npm.cmd run smoke:browser
```

Дальнейшая публикация шести библиотек описана в [publishing.md](publishing.md). Не публикуйте root или example. Не переписывайте архивы уже выпущенной версии. GitHub Release можно оформить отдельно по проверенному release-коммиту; в тексте перечислить шесть пакетов, ссылки на npm и изменения из CHANGELOG.

## Документация источников

- [npm package.json](https://docs.npmjs.com/cli/v11/configuring-npm/package-json/): description, keywords, repository.directory, homepage и bugs.
- [npm README updates](https://docs.npmjs.com/about-package-readme-files/): обновление README через новую версию пакета.
- [GitHub topics](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/customizing-your-repository/classifying-your-repository-with-topics).
- [GitHub Packages npm registry](https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-npm-registry): отдельный registry и связь его пакетов с repository.
