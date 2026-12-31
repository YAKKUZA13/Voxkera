# Studio implementation: E3

## Map review

After `npm run build`, start `npm --workspace @voxkera/example-character run dev`.
The root URL opens a 3D review of Copper Relay's starting layout. Studio shares
the game's grid, blocked cells, spawn locations and shipped owl/cell assets.
The citadel, lighting and camera are specific to Studio. The playable game
remains in `examples/asset-game`.

Drag with the left mouse button to frame a region. The comment field receives
focus immediately. Enter sends, Shift+Enter adds a line and Esc dismisses
the selection or cancels an outstanding request. Right drag pans, the wheel
zooms at the cursor and F fits the map. **Персонажи** opens the character
editor. In its viewport, click to pick a part, drag to comment or Alt-drag to orbit.

Only submitting the comment sends a PNG crop (up to 720 px on its longest
side), the text and scene context to the chosen CLI via the local Vite server.
Map context includes the four ground-plane corners in X/Z, the centers of
selected cells with walkability, and objects intersecting the selection.
Projected bounds can include occluded objects. The character view supplies
part IDs, source hash and pose metadata. The reply is advisory. It never
applies edits to the project.

Install the desired CLI on the Vite server's PATH, sign in and choose a model
with image input. The selector defaults to Codex. The server accepts only
`codex`, `opencode` or `omp`. Set the corresponding environment variable
before starting Vite to override the CLI model.

- `STUDIO_CODEX_MODEL` selects the Codex model. Use `codex login` to sign in.
  The ephemeral read-only command ignores user config, disables shell and
  multi-agent features, and sets `web_search="disabled"` via `-c`.
- `STUDIO_OPENCODE_MODEL` takes a provider/model ID. OpenCode runs standalone
  with a local deny-all permission policy and sharing disabled. Its archived
  sessions may remain in the CLI's local storage.
- `STUDIO_OMP_MODEL` selects the Oh My Pi model. The print command disables
  tools, sessions, skills and project context.

The local server creates a private temporary directory per request. Model
providers can receive the crop, your text and structured scene data, and may
bill the signed-in account. Esc cancels the local request. It cannot recall
data already sent. The route accepts only same-origin loopback requests in
Studio dev and preview. Static hosting omits the route. The server allows
one request at a time and stops the CLI after 120 seconds. No credentials or
command lines are supplied by the browser.

Run `node scripts/smoke-studio-map.mjs` after building to exercise the browser
and HTTP handler with a test response, without using a model account.
On POSIX with all three CLIs on PATH, run `node scripts/smoke-studio-agents.mjs`
afterwards. It runs the real adapters under temporary homes against a loopback
model and checks the prompt, image, tool list and response. Pass a PNG crop and
a context JSON file as two arguments to replay a PathOfBydlo selection.
Tested with Codex 0.177.3, OpenCode 2.7.0 and Oh My Pi 19.9.1.

### Optional host proposals

The PathOfBydlo dev sandbox supplies an optional `proposal` on a selection.
Only checking “Предложить правку” attaches the host's `patchTargets` to
the request. The CLI returns a JSON string containing a reason and a single
edit. The supported operations are palette color, attached box, part size,
sword assembly scale, held weapon scale, rotation key, wall height and
battlements, or a spawn position. Only targets in the selection are eligible.
The game validates the patch and renders both states at the same tick and
camera. For animation edits the player can inspect the key and adjacent poses.

Applying a proposal restarts the local sandbox with a reversible overlay.
A separate confirmation in the game can persist one reviewed character or
presentation change through its local Vite middleware. The game computes
the file path and replacement from the typed edit and checks for concurrent
changes. Generated spawn positions stay local. The CLI receives no write
capability. The Copper Relay map and the character editor default to text review.

Pass a `*-proposal.png` and matching `*-proposal.json` from the game to the
CLI smoke test to exercise structured responses.

## E3-01: source transactions

`examples/character/src/recipe-store.ts` owns immutable CharacterRecipeV1 source,
canonical Studio JSON and SHA-256 of those exact export bytes. It uses two-space
indentation with a final newline, switching to compact JSON when indentation
would exceed the one-million-character V1 limit. It does not own Babylon meshes. Clipboard/file source hashes from a
differently formatted input must be refreshed from the editor's current export
before applying an agent edit.

Edits use `{baseHash, commands:[...]}` outside the strict recipe. Supported commands:
set-part-pivot/parent, set-socket-position, set-palette-color, set-box-bounds,
set-ellipsoid, set-shape-color, add-shape and remove-shape; animation commands are
listed below. Targets use stable part /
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

## Local geometry editing

Open **Source → Geometry** after importing the original V1 file. Load a bound
CLI edit or choose a part, zero-based shape range and operation under **Start
from selected part**. The controls and JSON edit one draft. **Check cost** runs
the planner, attempts exact packing and checks the resulting whole V1. **Apply**
commits one revision to the shared history. Save before other V1 edits, which
detach procedural controls. Undo restores the associated base and edit. The
history size budget includes both strings.

**Save editable source** keeps the original base text and edit in a local
Studio file. **Open Studio source** validates both and rebuilds the model in a
fresh review project. **Save CLI edit** needs the original base alongside it.
**Bake V1** exports the exact geometry CLI bytes. **Export JSON** exports the
current Studio serialization. A review project contains the latter. Neither
runtime export embeds controls. See the [worked examples and checks](geometry-kernel.md).

## E3-02 / WO-04: source inspector and round-trip

Open `/?workspace=character` on the Studio server.
The [character workspace layout](studio-workspace.md) keeps import,
export and history in the header, parts in the left outline, camera/reset above
the viewport and animation playback below it. The contextual right inspector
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
patch rejection; generated owl ellipsoid edit and edited socket attachments;
desktop/mobile layout without horizontal overflow.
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

## E3-04: semantic source comparison

The inspector compares the last validated source against an immutable baseline
set on first import or explicit "Use current source as baseline". The list groups
parts, palette entries, sockets and clips by stable ID, with before/after values;
deleting an entity does not mark every later array element as modified. Array
reorders and other top-level changes are reported explicitly. Selecting a change
selects its source value and its part where applicable. Long before/after displays
are truncated with a visible notice; source export retains the full document.

Undo/Redo updates the comparison, while pinning a baseline changes neither source
nor history. Raw drafts are labeled pending and compare the last validated source.
A real new validated import establishes a new baseline. Palette changes are shown
as palette entries; they may affect multiple rendered parts without changing those
parts' shape definitions. No temporary editor IDs are added to strict v1 JSON;
shape indices in an agent command are valid only for its exact baseHash.

Verification: `tests/smoke-studio-comparison.ts` covers unchanged, edited, added,
removed and reordered entities, palette changes and baseline immutability. Browser
tests compare real before/after values, return to an empty diff on undo, pin a
baseline without changing the source hash, apply a current-hash agent edit and
reject a stale-hash edit without changing the valid preview/source.

## E3-05: timeline and pose stress review

At the E3-05 checkpoint the timeline was preview-only; the source editor below
now adds animation authoring. A socket edit preserves selected
clip and sampled time, then reattaches equipment by stable socket ID. The browser
suite samples all authored key times and 0/25/50/75/100% for every generated
owl clip (`scan`, `flap`, `alert`), including rotation and translated head poses.
Sampled poses keep the equipment grip/socket distance below 1e-6 world units,
preserve the source hash and do not emit gameplay events while seeking. This
verifies attachment alignment; it does not certify absence of intersections or
visual likeness to a reference.

The local report records navigation-through-ready wall time (including the
networkidle wait) and source-edit latency. These software-rendered observations
are not GPU timings, production frame-rate guarantees or physical-device tests.
Screenshots below show the real production Studio bundle and E1 knight recipe.

![Studio with the reviewed knight](../media/ai-native/studio-knight.png)

![Source changes before and after a pivot edit](../media/ai-native/studio-source-changes.png)

## SPEC-02/09/10 follow-up: animation source editor

Choose **Animate** in the fixed tool rail. Use its Clips/Tracks/Keys/Events tabs.
Add a clip on the selected
part, select its track and edit time, rotation, translation and interpolation.
Clip ID/duration/loop, track targets, keys and notification events support
add/update/remove. Selecting a clip also selects its preview. **Seek to selected
key** samples the exact authored time without dispatching events. No clip is
automatically added to a static asset.

All actions go through RecipeStore, public validation/compilation, canonical
export, history and the review-project source journal. Raw drafts/busy operations
lock these controls. A rejected edit preserves source/hash, history and preview.
Changing duration never silently rescales/deletes keys or events: an incompatible
duration fails. After a valid reduction, preview time clamps to the new duration;
removing the active clip returns to rest. Rotation is Euler radians, YXZ;
translation remains relative to rest in model-grid units.

Local agent command fields (all required, unknown fields rejected):

| Type | Fields besides `type` |
|---|---|
| `add-clip` | `clip` (complete public v1 clip) |
| `set-clip` | `clipId`, `id`, `duration`, `loop` |
| `remove-clip` | `clipId` |
| `add-track` | `clipId`, `track` (complete public v1 track) |
| `set-track` | `clipId`, `partId`, `part`, `interpolation` |
| `remove-track` | `clipId`, `partId` |
| `add-key` | `clipId`, `partId`, `key` (`time`, `rotation`, `translation`) |
| `set-key` | `clipId`, `partId`, `keyIndex`, `key` |
| `remove-key` | `clipId`, `partId`, `keyIndex` |
| `add-event` | `clipId`, `event` (`id`, `time`) |
| `set-event` | `clipId`, `eventIndex`, `event` |
| `remove-event` | `clipId`, `eventIndex` |

Wrap these in the existing `{baseHash, commands}` patch envelope. Track identity
is its unique part ID within the clip. Keys/events use source-scoped indices:
v1 permits repeated event IDs. Add/retime operations sort keys/events by time;
duplicate key times fail validation, while equal event times remain legal.
Indices in a multi-command transaction address its evolving private clone,
so remove several indices in descending order. Removing the final key/track fails
unless the same atomic transaction supplies a replacement or removes the clip.
The public engine schema, exports and package versions remain unchanged.

`tests/smoke-animation-editor.ts` verifies command coverage, sampled linear/step
poses, chronological retiming, duplicate event IDs, invalid/oversized batches,
immutable history and reimport. `node scripts/smoke-animation-editor.mjs` uses
the production bundle for actual source CRUD, posed sockets/attachments (<1e-6
world units), authored playback markers, seek without events, ten file round
trips, undo/redo, clip rename/removal, duration clamping, guarded agent patches
and expanded mobile layout. Logs/artifacts: `artifacts/ai-native/animation-editor/`.
The committed browser report and screenshot show automated workflow evidence,
not independent human approval or animation aesthetics acceptance.

Full `npm run ci` and all seven `npm run smoke:browser` suites passed after the
final implementation (2026-11-04). [Browser report](evidence/animation-editor-browser.json)
includes exact source/code/screenshot hashes; [the edited owl source](evidence/copper-owl-animation.json)
can be imported directly into Studio. No new Tower runtime test is claimed by
this editor-only step; isolated public tarball consumers passed within CI.

![Animation source editor with authored owl pose](../media/ai-native/studio-animation.png)

Structural part/socket operations from audit item 4 are now implemented in
[studio-structure.md](studio-structure.md), including source commands, reference
rewrites, explicit cascade and posed attachment/history checks. The subsequent
[split/merge](studio-topology.md) and [playable consumer](game-consumer.md) steps
are also implemented; the audit tracks the remaining Scene Studio work.
