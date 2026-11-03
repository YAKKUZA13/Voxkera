# Архитектура, границы пакетов, ADR

## 1. Logical architecture

```text
Reference image ───> Chat/Agent Vision ───> Voxkera Agent Skill
                                                  │
                              Structural observations + design plan
                                                  │
                                             Recipe source
                                                  ▼
                        @voxkera/engine-recipe (Zod, semantic checks)
                                                  │
                        @voxkera/voxel-core (compileCharacterAsset)
                                                  │
                     @voxkera/voxel-babylon (templates, rigs, sockets)
                                                  │
                      Babylon preview / Studio / consumer games
                                                  │
                         review evidence ← screenshots/metrics
                                                  │
                     corrected recipe ← chat/agent or Studio patches
```

Для Building pipeline отдельно: `RecipeV3 → compile(RecipeV3, PrimitiveRegistry) → Recipe v2 flat building IR → scene construction`. Не подменять этим Character compiler.

## 2. Package boundary policies

| Слой | Может знать | Не может знать |
|---|---|---|
| `engine-recipe` | JSON, schema, typed records, deterministic compile, validation | Babylon, DOM, React, Tower gameplay |
| `voxel-core` | voxel math, meshing, animation sampling, compiled character | browser, input, camera, networking |
| `voxel-babylon` | Babylon mesh/rig/sockets/material mapping | Tower economy, enemy AI, skill content |
| `engine-scene` | neutral scene/fragment semantics | Babylon-specific lights/shaders |
| `scene-babylon` | Babylon scene assembly, visual effects | game rules, character generation via LLM |
| `tools/cli` (proposed) | public exports, fs, structured diagnostics | secret internal APIs, network by default |
| `examples/character` → Studio | editor UI, preview, selection, source patching | new gameplay engine |
| `skills/voxkera-assets` | instructions, contract docs, sample recipes | arbitrary executable code as recipe data |
| Tower/ARPG | game logic, controllers, levels | copied engine implementations |

## 3. ADR-001: Source format MUST remain backward compatible

**Decision:** Character v1 и Building v3 — официально поддерживаемые dialects; implement `RecipeRegistry`/`AssetFacade` *над ними* вместо invasive merge. `formatVersion` и `format_version` оставляем как есть до explicit major migration. `type='character-v1'`/`type='building-v3'` используется в toolchain metadata (не вставляется внутрь strict JSON).

**Why:** существующий valid content и Tower consumer. **Consequence:** некоторые инструменты должны иметь route-specific implementation.

## 4. ADR-002: Strict executable data, no dynamic code

**Decision:** recipe — JSON без eval/JS callbacks/expression language/external URL. Procedural генераторы — allowlisted code with typed parameter records. **Why:** безопасность и воспроизводимость. **Consequence:** выразительность ограничена, расширяем примитивы после tests.

## 5. ADR-003: One authoritative schema

**Decision:** `characterRecipeSchema` Zod — единственный structural authority для v1; JSON Schema generated through `characterRecipeJsonSchema` для агентских клиентов и редактора. Semantic validator от runtime; CLI их вызывает, не переписывает. **Consequence:** schema snapshots + contract tests, чтобы docs/Skill не расходились с библиотекой.

## 6. ADR-004: Provenance and quality sidecars

**Decision:** наблюдения, confidence, crop references, provenance, camera plan, review comments, hashes, comparative metrics — `*.review.json`/`*.intake.json`, **не новые поля** `CharacterRecipeV1`, т.к. Zod strict. **Consequence:** recipe может работать автономно; Studio хранит sidecar рядом.

## 7. ADR-005: Chat mode = bounded claim

**Decision:** chat-only skill выдаёт JSON и checklist, не утверждает `compiled=true` или `visual_match=true`. Executable-agent version запускает реальные команды/рендер. **Consequence:** абсолютно разная гарантия качества у двух режимов.

## 8. ADR-006: Editing semantic source

**Decision:** действия UI генерируют операции над recipe AST, а не изменяют только Babylon Mesh. Undo/redo по командами; compile + preview. **Consequence:** нужны сохранение индексов или stable IDs и error reconciliation.

## 9. ADR-007: Babylon first, renderer independence where it already exists

**Decision:** P0 всё через текущий Babylon adapter, ядро без Babylon; Three.js adapter не входит в ближайший roadmap. **Why:** не размазывать время на инфраструктуру.

## 10. ADR-008: Manual visual judgment is not a compiler result

**Decision:** geometry tests may detect overlaps/holes/limits; likeness оценивается отдельно агентом/человеком при сохранённых сравнениях. Автоматические IoU/color metrics только вспомогательные. **Consequence:** no fabricated fidelity score.

## 11. ADR-009: Streaming starts from manifest

**Decision:** никакого browser call stack interception; asset manifest, zone activation, abortable preloads, caching и budgeted scheduler. Только после сравнения с eager/lazy baseline.

## 12. ADR-010: License hygiene

**Decision:** изучить img2threejs methodologies, но не копировать его runtime algorithms/ассеты без отдельной юридической проверки и атрибуции; использовать ссылки и независимую реализацию. Skills хранить в repo с нашим license.

## 13. Синхронизация пакетов

- При изменении recipe exports запускай api snapshot update только в PR с review.
- В SDK/CLI не импортируй `src/...` из соседнего пакета: только публичный package root.
- Не заставляй engine-recipe зависеть от Babylon или Playwright.
- Всегда проверяй consumption from packed tarballs (`smoke:pack`), а не только workspace symlinks.
- Strict ESM: использовать реальные extension `.js` в TS NodeNext, consistent exports.

## 14. Data and failure contracts

Ошибки должны иметь code, JSON Pointer, severity, message, suggested action. Статус каждой операции: `unvalidated`, `structure_valid`, `compiled`, `rendered`, `visually_reviewed`, `approved`. Переходы назад при изменении recipe. Never reuse screenshot review for a changed recipe hash.
