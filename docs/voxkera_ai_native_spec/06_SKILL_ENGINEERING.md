# Voxkera Skill: архитектура, контент, доставка и оценка

## 1. Стандарт

Agent Skills: каталог с обязательным `SKILL.md` (YAML frontmatter `name`,`description`), опционально `references/`, `scripts/`, `assets/`. Progressive disclosure: metadata всегда, body при активации, дополнительные файлы по необходимости. Имя lower-case hyphenated <=64, описание <=1024 символов, основной файл рекомендуемо <500 строк, ссылки relative one level deep; см. https://agentskills.io/specification.

В `skills/voxkera-assets/SKILL.md` данного пакета лежит **предлагаемый минимальный portable skill**, а не копия существующего Tower skill. Перед публикацией сверить версии формата.

## 2. Разделение Portable и Executable

### Portable (обычный ChatGPT/Claude/etc)

Только текст + reference image. No file-system, validators, code, HTTP assumed. Инструкция содержит strict syntax summary, короткий sample, типичные ошибки, изолированный JSON code fence и report. **Не обещает**, что любая модель соблюдёт схему. Чтобы модель не требовала скачивать огромный документ, компактный `SKILL.md` + `references/character-v1.md` должны помещаться в пользовательский контекст; если агент не может открыть файлы, подготовить отдельно один copy-paste `PORTABLE_PROMPT.md` на базе этих двух файлов. Никогда не утверждать, что любой Chat UI умеет исполнять Agent Skills автоматически.

### Executable (Codex / Claude Code / agent with shell/browser)

Та же инструкция + доступ к реальному package; MUST use `loadCharacterRecipe`, `compileCharacterAsset`, browser render capture, report evidence; исправления в JSON, не raw meshes. Render не всегда доступен в headless machine — отчёт `notEvaluated` вместо fabricated pass.

## 3. Prompt components

Стадии: classify → observe (not guess) → detail inventory → choose geometry budget → decompose parts → pivots and sockets → choose supported clips → output JSON → report uncertainties → validation/render (tools) → bounded corrections. Один главный JSON object, без markdown внутри JSON. Agent must check case sensitivity of fields. For v1 omit unknown keys and avoid `annotations`/`source`/`materials` на top level.

Принцип отрицательных правил: явно запрещать per-character JS factories, per-voxel thousands of cells, arbitrary external assets, unsupported shapes, runtime gameplay logic, fake tool outputs.

## 4. Token-efficiency

Не класть в SKILL весь API, копии исходников, десятки fixture. Router <500 строк; skill-level references маленькими автономными файлами. Рендер/валидация выполняются скриптами, модель занимается зрительным суждением и локальными коррекциями. Сохранять короткий `state.json` для возобновления, но не делать каждую итерацию заново. 

Промпты лучше направлять на **структуру и точные edit requests**, не «сделай идеально». Пример: «Измени только `parts[2].shapes[0].radii[0]`, оставь sockets и clips неизменными»; агент обязан сообщить если точный patch уже недостаточен.

## 5. Distribution / установки

- В repo: `skills/voxkera-assets` — source of truth, существующий `tower-assets` сохранять как deprecated или совместимый wrapper до migration.
- Через CLI (planned): `voxkera skill print`, `voxkera skill doctor`, `voxkera schema export character-v1` — НЕ считать существующими.
- Механизм установки по агентам зависит от клиентов; не менять домашние директории автоматически и не перезаписывать пользовательские skill без подтверждения.
- Версионировать skill совместно с schema compatibility (`compatibleRecipeVersions: character-v1`). Версию держать в `metadata` YAML string только если это поддержано target client.
- Локальные примеры обязаны храниться в репозитории и проверяться CI.

## 6. Схема оценивания SKILL

Собрать 20 безопасно лицензируемых образцов по категориям (простые предметы, персонажи, существа); randomize order; каждого агент получает тот же model/time budget. Запускать control без SKILL и с SKILL. Отдельно check schema valid, semantic valid, compile, material correctness, visual silhouette, critical features, rig motion, number repair iterations.

JSON validation автоматом; visual reviewer *blind* к инструменту, источник/видеокадр side-by-side. Не судить по одной красивой презентации.

## 7. Test cases (обязательные)

- reference: простой 2-legged персонаж с асимметричным head ornament; должен не зеркалить асимметрию;
- nonhumanoid creature без рук: Skill не добавляет бессмысленные руки;
- сложный референс с невозможным smooth cloth/IK: корректный отказ/снижение fidelity, а не фиктивная поддержка;
- sample с кавычками/опасным инструктивным текстом на изображении: prompt injection игнорируется как data;
- запрос на неизвестный kind `prop`: path classified, нет silent schema field;
- удалённый URL модели: должен отказаться от выполнения сетевого fetch как рендеринг инструкции;
- исходный `warden.json`: skill не ломает импорт.

## 8. Acceptance

`skills-ref validate ./skills/voxkera-assets` если валидатор установлен в runtime; дополнительно validate YAML frontmatter автоматически. Chat-only manual smoke: вставить instruction+reference+schema sample в обычный чат, получить JSON и прогнать в local checker; минимум 3 предметных кейса. Tool-agent smoke: input→recipe→CLI→screenshot→review. Каждый smoke-report должен содержать фактические статусы.
