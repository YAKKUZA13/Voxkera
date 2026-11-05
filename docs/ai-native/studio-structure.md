# SPEC-02/09/10: structural parts and attachment points

This step extends the existing Character v1 source editor. It does not change
Character v1, Building v3, engine exports or package versions. The subsequent
split/merge step is now implemented in [studio-topology.md](studio-topology.md).

## User path

- Select a part in the outline, then **Model → Parts**. Rename it or add an empty
  child at its joint. Adding a child selects it and opens **Shape**, where the
  existing box/ellipsoid controls provide geometry editing.
- **Delete part** is available for a non-root part without children, sockets or
  animation tracks. Referenced parts are protected by default. **Delete branch
  and its references** explicitly shows the numbers of parts, points, tracks and
  empty clips that will be removed, then enables the branch operation.
- **Model → Points** has Position, Owner / ID, Add and Remove controls. The point
  selector stays visible. New points start at the selected owner's absolute joint
  and open Position for adjustment. Removing the last point leaves Add available.
- The fixed undo/redo controls restore complete validated source. Deleting a
  selected part falls back to the actual root; a deleted point falls back to an
  existing point or none. No manual search through a long inspector is required.

IDs are validated by the public engine. Renaming a part rewrites child-parent,
socket-owner and clip-track references atomically. Renaming a point retains its
owner/location. Rename mappings are outside the recipe; they keep part/point/
track selection and an existing preview attachment through edits and undo/redo.
They support multiple renames and temporary-name swaps within one transaction.

Changing a part's parent or a point's owner retains its model-absolute **rest**
coordinates. Animation explicitly inherits the new parent/owner, so this operation
does not promise identical motion in every clip. The UI explains this distinction
for socket owners; no compensation keys or new recipe fields are invented.
Renaming alone preserves transforms across all clips.

Root deletion is disabled in the interactive editor. The engine still validates
the final result of an explicit agent transaction: zero roots/parts, cycles,
unknown owners, duplicate IDs, missing geometry and exceeded budgets fail
atomically. A batch can explicitly reassign references before deleting a part.
Cascade deletion removes descendant parts and their points/tracks, then clips
with no remaining tracks, including those clips' notification events. It retains
unrelated points and track/event ordering within surviving clips. The scope is
displayed before execution; there is no automatic silent cascade.

Deleting an attached point disposes the preview equipment. Source undo restores
the point, but does not recreate a previously removed preview attachment. Source
edits and the sidecar journal retain the existing correction-budget and hash
conflict guards. Review issue links follow renamed/reindexed parts, sockets and
tracks; a removed target loses its navigation link instead of pointing at the
next array element. Issue messages remain for explicit review/resolution; source
history does not resurrect discarded issue-navigation metadata.

## Local agent commands

Use the existing `{baseHash, commands}` envelope. All listed fields are required;
unknown command/payload fields fail. These are editor commands, not new public
engine exports or RFC 6902 patches.

| Type | Fields besides `type` |
|---|---|
| `add-part` | `part`: complete strict v1 part |
| `rename-part` | `partId`, `id` |
| `remove-part` | `partId`, `cascade`: boolean |
| `add-socket` | `socket`: complete strict v1 socket |
| `rename-socket` | `socketId`, `id` |
| `set-socket-owner` | `socketId`, `partId` |
| `remove-socket` | `socketId` |

The existing `set-part-parent {partId,parentId}` and `set-socket-position
{socketId,value}` commands still apply. IDs and array indices in later commands
refer to the evolving private transaction clone. Stale baseHash files cannot
overwrite a newer rename or deletion. Command payloads and source snapshots are
not mutated by later edits.

## Verification

`tests/smoke-structure-editor.ts` checks CRUD, duplicate/unknown/cyclic/oversized/
unsupported edits, protected deletion and counted cascade, compound rename
mapping and history, atomic rejection, review-link rebasing and reimport.
Using the public Babylon adapter and NullEngine, it compares actual world matrices
for every part/socket at quarter-times of every owl clip after renaming. Parent/
owner changes retain rest matrices and deliberately inherit the new animation.
The rigs/templates release all meshes, materials and transform nodes.

`scripts/smoke-structure-editor.mjs` exercises actual UI transactions, posed sword
attachments through part/point rename and undo/redo (<1e-6 world-unit anchor error),
rest-preserving owner changes, source-preserving failure cases, cascade scope,
ten real export/import cycles, guarded agent edits, mobile layout and deleting /
recreating the last socket. Example/evidence logs are under
`artifacts/ai-native/structure-editor/`. This is technical workflow evidence, not
independent human approval of model likeness or animation aesthetics.

Full `npm run ci` (including isolated public tarballs) and all nine
`npm run smoke:browser` suites passed. A final structural browser run also uses
the owl's translated/tilted `alert@0.25` pose to confirm rename preservation.
[The report](evidence/structure-editor-browser.json) records exact code/source/
screenshot hashes; [the edited source](evidence/structure-edited-owl.json) is
directly importable. Logs: `{ci-commit,browser-commit,current-posed}.log` in the
artifact directory above. Public engine packages did not change; this step does
not claim a new Tower or physical-device run.

![Part management with explicit branch scope](../media/ai-native/structure-parts.png)

![Recreated attachment point](../media/ai-native/structure-points.png)
