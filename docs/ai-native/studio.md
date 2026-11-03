# Studio implementation: E3

## E3-01: source transactions

`examples/character/src/recipe-store.ts` owns immutable CharacterRecipeV1 source,
canonical two-space JSON with a final newline, and SHA-256 of those exact export
bytes. It does not own Babylon meshes. Clipboard/file source hashes from a
differently formatted input must be refreshed from the editor's current export
before applying an agent edit.

Edits use `{baseHash, commands:[...]}` outside the strict recipe. Supported commands:
set-part-pivot/parent, set-socket-position, set-palette-color, set-box-bounds,
set-ellipsoid, set-shape-color, add-shape and remove-shape. Targets use stable part /
socket / palette IDs and a shape index scoped to that source hash. Unknown command
types/fields or missing targets fail without changing source. Batches contain 1..64
commands; they are atomic. Value ranges, graph references and actual geometry
remain validated/compiled by public engine exports before a source commit.

History stores immutable validated source snapshots, not mutable render objects.
It is bounded to 100 undo steps and 4,000,000 characters of past source; redo is
cleared by a new edit. Undo/redo recompiles the target source before changing state.
Async SHA-256 operations reject stale concurrent edits; an explicit new draft can
cancel an in-flight operation. Patches never execute JavaScript or insert editor
fields into v1 JSON. A failing transaction preserves the previous source/hash.

Unit verification: `tests/smoke-character-store.ts` executes 100 seeded randomized
edit/undo/redo/export/reimport sequences, runtime immutability, invalid atomic
batch, stale hash, overlapping async edits, cancelled edit and unsupported command.

## E3-02 / WO-04: source inspector and round-trip

Start `npm --workspace @voxkera/example-character run dev` and open the printed
localhost URL. The left panel loads recipes, selects parts/sockets, samples clips
and switches between front/side/back/three-quarter views. The right inspector
edits parent links, absolute pivots, box bounds, ellipsoid centers/radii, shape
colors, palette entries and socket positions. Add/remove-shape edits use the same
source transaction path. Numeric fields never silently clamp invalid values.

Every accepted edit recompiles source and replaces the preview while retaining
selection, clip/time and an attachment whose socket still exists. Undo/Redo also
works with Ctrl/Cmd+Z and Ctrl/Cmd+Shift+Z (or Ctrl+Y) outside text inputs. Editing
raw JSON creates a draft and locks the inspector until successful validation;
invalid edits leave the last valid source/hash and preview intact. Validated
export downloads the canonical recipe; editor/preview state is never serialized.

Agent edit files contain only `baseHash` and `commands`, for example:

```json
{"baseHash":"<current source hash from inspector>","commands":[{"type":"set-part-pivot","partId":"head","value":[0,12,0]}]}
```

These are allowlisted semantic commands, not RFC 6902 JSON Patch and not code.
A stale hash is rejected; obtain a fresh export before regenerating the edit.
WebCrypto requires localhost or HTTPS; on an insecure host the ordinary validated
viewer remains available and reports that source-history editing is unavailable.

`node scripts/smoke-studio.mjs` tests the production bundle: warden pivot selection,
undo/redo and ten actual file download/import cycles; invalid edit/stale agent
patch rejection; generated owl ellipsoid edit and edited socket attachment at
three animation times; desktop/mobile layout without horizontal overflow.
Evidence and one observed socket-edit latency are under
`artifacts/ai-native/e3-ui/`; this is a local software-rendered check, not a
physical-device or representative performance benchmark. Full CI and the existing
browser/resource-lifecycle and deterministic CLI-render regressions also apply.
Canvas-only captures exclude editor text and UI controls.

## E3-03: reference review and issues

Load a local PNG/JPEG/WebP under Reference comparison, then adjust opacity, scale
and horizontal/vertical alignment. Images retain their aspect ratio. The UI always
labels the projection as unaligned: matching a camera is a human review action,
not an automatic visual pass. The bitmap stays in browser memory, is never added
to recipe JSON and is released when removed or the workspace is disposed. No
remote image service or account is required. The host accepts up to 8 MB and
8192 pixels per dimension. Reference controls and four named camera views only
affect preview state.

Diagnostic JSON Pointers are clickable: a click selects the offending value in a
parseable raw JSON draft and its part when applicable. Invalid syntax still shows
the error without inventing a source location. Escaped keys and nested arrays are
covered by `tests/smoke-studio-navigation.ts`. The Studio browser suite verifies
navigation, raster decoding, alignment/opacity controls, camera changes, rejected
unsupported image types and unchanged recipe/hash after reference review.

The black/gold knight example is byte-identical to the E1 skill sample, including
the user's shoulder enlargement. The demonstration comparison image in the
browser test is a generated render, explicitly not the original chat attachment.
Desktop/mobile evidence is in `artifacts/ai-native/e3-ui/`.

E3-04 changed-source views remain the next step.
