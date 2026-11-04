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
node scripts/ai-native/cli.mjs render tests/fixtures/warden.json --out artifacts/review --json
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
| 4 | Renderer/capture/preview failure |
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
Existing `validate:character` remains compatible.

## Render: E2-03 / WO-03

`render <file> --out <local-directory> [--views front,side,back,three-quarter]`
`[--clip id --time seconds] [--force]` validates/compiles before launching a browser.
It uploads that exact source snapshot through the existing Character Example and
waits for a new successful source revision, even when its id equals the initial
warden. Export is checked against the validated source; viewport rendering is real
Babylon, not a replacement renderer. Build the Example first (`npm run build`).

The opt-in `?review=neutral-v1` profile provides a neutral background and balanced
white key/hemisphere fill, so dark rear surfaces can be inspected. Default Example
lighting is unchanged. Orthographic named cameras frame actual model bounds;
animation is frozen at rest or the requested clip/time. Framing follows actual
posed bounds, including a translated root, instead of assuming the rest centre.
No new engine API.

Output: `<out>/<source-sha256>/<profile-sha256>/` with four actual PNGs by default,
source `recipe.json`, and `summary.json`. The profile records actual browser/GPU
backend, angles, viewport/DPR, light values and built bundle hash. Each PNG has
dimensions, content hash and a nonblank gate. One-color geometry is valid; the
general gate requires a visible foreground, not eight unrelated material colors.
`rendered:true` does not imply fidelity or human approval: `visualStatus` stays
`notEvaluated`. No image base64/progress appears on stdout.

Existing output is rejected without `--force`; output names use hashes and
allowlisted views, never untrusted recipe paths. Forced jobs invalidate an older
success manifest before capture. Browser errors fail with exit 4; missing browser
or stale/missing build is an explicit environment limitation (exit 5), without
fake PNG or success. User-selected clip/view errors exit 2. Failed source input
retains validation/compile exits and never starts a browser job.

`scripts/smoke-asset-render.mjs` is included in `npm run smoke:browser`. It renders
the same one-cell `warden` id through the initially loaded 353-voxel warden viewer,
checks round-trip, PNG hashes/dimensions, repeatable captures in one fixed environment,
overwrite/force, malformed views, absent clip and unavailable-browser behavior.
It also moves the entire model 100 grid units through an authored clip; the
neutral camera reframes posed bounds rather than returning a blank offscreen image.
Cross-OS/GPU pixel equality is not promised; environment/profile hashes distinguish
captures. The separate [review command](render-review.md) now provides
albedo/silhouette passes, game-size views and every clip's quarter-pose matrix.

E2-03 verification: `npm run ci` and `npm run smoke:browser` passed, logs under
`artifacts/ai-native/e2-03/`. `knight-render.json` records a real four-view run of
the E1 knight with the new neutral profile. Older E1 images retain their own
lighting profile and are not overwritten or treated as pixel-equivalent snapshots.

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
