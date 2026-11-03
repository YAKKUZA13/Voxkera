# Asset CLI: E2-01 / WO-02

Repository command, using installed `@voxkera/engine-recipe` and
`@voxkera/voxel-core` public roots. No new engine API, workspace package,
runtime dependency, network access, or published `voxkera` binary is introduced.

```powershell
npm.cmd run --silent asset -- validate tests/fixtures/warden.json --type character-v1 --json
node scripts/ai-native/cli.mjs validate skills/voxkera-assets/assets/black-gold-knight.json --json
node scripts/ai-native/cli.mjs --help
node scripts/ai-native/cli.mjs --version
node scripts/ai-native/cli.mjs inspect tests/fixtures/warden.json --json
node scripts/ai-native/cli.mjs schema export character-v1 --json
```

Use native Node or npm `--silent` for machine output: npm's own banner is outside
the CLI contract. The CLI always writes one JSON object to stdout, including
usage/errors; it emits no progress logs. `--quiet` preserves that result.
The default dialect is explicitly character-v1; other dialects are unsupported.
`--version` reports the host root package version and CLI contract version 1,
not a claim that this repository command was published to npm.

## Contract decision

| Exit | Meaning |
|---:|---|
| 0 | Success (or help/version) |
| 1 | Unexpected internal tool failure |
| 2 | Invalid arguments, local IO/UTF-8/JSON/schema/semantic input |
| 3 | Structurally/semantically valid source failed geometry compilation |
| 4 | Reserved for the subsequent render command |
| 5 | Unsupported command/dialect/input capability, including network URLs |

Result includes `ok`, `dialect`, `schemaVersion`, `stage`, `validated`, `compiled`,
`stats`, `errors`. Errors preserve engine code/path/message and add tool-level
`severity: error`, sorted by path/code. No engine code is renamed. Failed compile
retains `validated:true`, `compiled:false`. Metrics come from actual compiler output.

Input is a regular local UTF-8 file, capped at **1,000,000 bytes**. Size is checked
before reading, and the actual read is limited to ceiling+1 bytes even if a file
grows. Non-regular files are rejected, invalid UTF-8 is rejected, BOM is not
silently removed. The engine's separate JS-character/work ceilings still apply.
JSON is data only; no expressions, dynamic imports or generated code are evaluated.
Input paths are explicit caller-selected local files, including absolute paths;
the command does not fetch remote references or write model files.

`schema export character-v1` emits the exact public JSON Schema object, without
an envelope, so stdout can be redirected to a schema file. `inspect` validates and
compiles before returning source SHA-256, actual installed voxel-core version (or
null if metadata is unavailable), root/part/socket/clip IDs, palette and topology,
per-part occupied bounds and whole-asset bounds. Bounds include half-cell faces,
not just voxel centres; empty joint parts have null bounds. Shape order is preserved.
Sharing/GPU stats are not invented by this renderer-independent command.
Render belongs to the next E2 commit. Existing `validate:character` remains compatible.

## Verification

`tests/smoke-ai-native-cli.ts` runs actual child processes from another cwd, checks
warden's real 353 voxels and deterministic JSON, 13 invalid vectors, directory /
missing-file / URL / dialect / argument errors, help/version and compile-stage exits.
Each process has a test timeout. No duplicated Zod schema.

`tests/pack-cli.mjs`, called by `smoke:pack`, runs the copied repository CLI
against isolated engine tarballs with native Node, without tsx or engine source
links. This verifies the repository adapter's consumption, not npm CLI distribution.
Inspection tests also verify exported schema parity, topology and correct bounds
for an asymmetric inclusive box, plus stable geometry under whitespace-only edits.

Commands: `npm.cmd ci`, `npm.cmd run ci`. Logs are under
`artifacts/ai-native/e2-01/`. The prior E1 tests and packed consumers remain gates.
