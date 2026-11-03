# CLI / Tooling API — контракт для агентских вызовов

## Статус

Команды **предлагаемые**. Существующая проверенная команда monorepo: `npm run validate:character -- tests/fixtures/warden.json`. Не утверждать, что `voxkera` binary существует до его реализации.

## Почему CLI

Агенту нужен стабильный способ проверки, не требующий знания private TypeScript symbols. P0 лучше Node.js ESM script в repo на публичных `@voxkera/*` exports; npm-distributed CLI — P1 после tests. CLI MUST работать offline и не делать network requests.

## Команды (предлагаемый интерфейс)

```bash
voxkera validate assets/guardian.json --type character-v1 --json
voxkera inspect assets/guardian.json --type character-v1 --json
voxkera schema export character-v1 > character-v1.schema.json
voxkera render assets/guardian.json --views front,side,back,three-quarter --out ./review --json
voxkera skill doctor --json
voxkera pack ./assets --out ./dist/assets  # P4 only
```

CLI flags MUST have `--help`, `--version`, `--json` for tooling, `--quiet` only suppress human logs. JSON data on stdout; diagnostics/logs on stderr. Exit codes: 0 success, 2 invalid input, 3 compiler/build error, 4 renderer/error capture, 5 unsupported capability, 1 internal tool error. Exact mapping RFC and tests prior to publish. Machine stdout must be a **single object**; never leak progress to stdout.

## Validate contract

```json
{
  "ok": true,
  "dialect": "character-v1",
  "schemaVersion": 1,
  "validated": true,
  "compiled": true,
  "stats": {"candidateCells": 200, "meshingCells": 220, "voxels": 98},
  "errors": []
}
```

Values above **illustrative**; actual stats from compiler. Never synthesize metrics. If schema passes but compile fails: `validated=true, compiled=false`, detail errors.

## Inspect contract

Types: `partIds`, `socketIds`, `clipIds`, `rootPartId`, bounds, material/palette inventory, warning flags, sourceHash, runtimeVersion, and if available actual sharing/template stats. No arbitrary mesh dump as default.

## Render contract

Given a valid recipe create Babylon scene, neutral profile, readiness hook and screenshots. Image files are binary deliverables, no base64 in stdout; return paths and actual dimensions, browser version, renderer flags, hash. Browser missing → explicit unsupported environment, not fake PNG.

## CLI input security

- Reject oversized files before reading full bytes; finite max size and total time budget.
- Refuse network URLs (`http://`, `https://`) for recipe in P0; no dynamic import of user paths.
- Constrain output paths to explicit output directory, avoid path traversal/untrusted filenames and overwrite unless `--force`.
- Escape terminal/control characters in diagnostics; CLI output uses plain JSON data.
- Validate file content and keep compiler budgets before mesh allocations.

## Programmatic API facade (future)

```ts
// PROPOSED ONLY
interface VoxkeraAssetTools {
  validate(text: string, opts: {dialect: 'character-v1'}): Promise<ValidationReport>;
  inspect(text: string, opts: {dialect: 'character-v1'}): Promise<InspectionReport>;
  compile(text: string, opts: {dialect: 'character-v1'}): Promise<CompiledAsset>;
}
```

Facade = adapter over real `loadCharacterRecipe` and `compileCharacterAsset`, not duplicated compiler. Avoid adding package merely for one wrapper until patterns stabilize.

## Acceptance

1. File with valid `warden.json` returns success and actual stats.
2. A file with unknown `kind` returns invalid input and correct pointer.
3. Large hostile file terminates within bounded time/memory.
4. `--json` always parseable, stderr has human details only.
5. Packed consumer can invoke CLI without `src/` imports.
6. `schema export` JSON matches exported schema and tests.
7. When browser capture unavailable, CLI says so, no false pass.
