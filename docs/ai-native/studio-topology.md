# SPEC-09: exact split/merge of parts

**Model → Parts → Split / Merge** extends the existing fixed workspace. This is
a local Character v1 editor operation, with no new engine/schema exports.

Split moves selected whole shapes to a new child at the original joint's pivot.
The original part retains its animation tracks; the new child inherits that
motion. Points and immediate child parts move only when explicitly checked.
Moving every shape is supported: the original node remains an empty animated
joint. Source shape order, coordinates, palette and clip events are preserved.
The agent command may choose a different absolute pivot; the zero-motion child
still preserves world placement. No per-voxel brush or cutting a primitive is
implied by this shape-level split.

Merge moves geometry, points and children into the direct parent or a sibling.
It is accepted only when exact behavior can be retained:

- Into the parent: the removed child's own tracks must be absent or identity.
- Siblings: both motions must be identity, or their pivots and authored tracks
  must match exactly in every clip. Equivalent-but-differently-authored curves
  may be conservatively rejected; there is no approximate animation baking.
- Identity tracks are retargeted when needed to retain a clip's timing/events;
  duplicate compatible tracks are removed. Empty clips are not silently deleted.
- The public compiler rasterizes the two shape groups before the operation.
  Intersecting occupied cells are rejected, preventing changed voxel ownership,
  duplicate surfaces on split or hidden recoloring on merge. Disjoint groups may
  have adjacent voxels; removal of internal faces does not change occupancy.
- The final public validation/compiler enforces graph, shape, part and work
  budgets. Rejected operations keep source, preview and history unchanged.

Commands in the existing `{baseHash,commands}` envelope:

| Type | Required fields besides `type` |
|---|---|
| `split-part` | `partId`, `id`, `shapeIndices`, `socketIds`, `childIds`, `pivot` |
| `merge-parts` | `partId`, `targetId` |

Indices refer to the exact source hash and evolving transaction clone. At most
four topology operations may occur in one transaction, bounding repeated raster
checks. Socket/child lists contain only directly owned IDs. Source undo/redo and
export/reimport remain canonical. The UI selects the resulting part; source
history uses existing fallback selection for removed nodes. Ambiguous subshape
review links are cleared when a shape collection changes length. Removed-part
issue messages remain historical rather than being reassigned to unrelated IDs.

`tests/smoke-topology-editor.ts` compares actual world voxel positions/materials
and socket locations at quarter and intermediate times in every clip through
split and merge, including a changed pivot and transferred children. It checks
compatible animated siblings, overlap/independent-motion rejection, history and
reimport. `scripts/smoke-topology-editor.mjs` checks real UI, posed attachments,
negative cases, mobile navigation and an actual canonical Studio file export.

The exported owl retains the animated `head` joint and places its head geometry
and `head-top` point on the new `head-shell` child. Its unchanged clips exercise
normal inheritance. This file is the planned input to the next game-consumer
step; this editor commit alone does not establish game integration or likeness.
The subsequent [Copper Relay consumer](game-consumer.md) now completes the
playable delivery step using these exact exported bytes.

Full CI, isolated public tarballs and all ten browser suites passed. The
[browser report](evidence/topology-editor-browser.json) binds code, screenshot
and [actual Studio export](evidence/studio-export-owl.json) hashes. Logs:
`artifacts/ai-native/topology-editor/{ci,browser}.log`.

![Split/merge workspace](../media/ai-native/split-merge.png)
