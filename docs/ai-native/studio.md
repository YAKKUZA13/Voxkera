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
Browser editing and its UI/e2e evidence are the next E3 step; this source store
alone is not a completed Studio UI.
