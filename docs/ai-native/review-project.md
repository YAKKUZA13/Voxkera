# SPEC-03/05/09/14/20: local review projects

Implementation checkpoint: project model, Studio panel, persistent reference /
alignment, source-bound features/issues/evidence/decisions and bounded correction
journal. Full CI/tarballs and all browser suites passed, followed by the current
project/evidence browser check. No Character v1/Building v3 schema or public engine export changes.

## Workflow and format

Choose **Review** in Studio's fixed tool rail. Its Notes/Features/Issues/Captures/
Decision tabs organize the project. Record intake notes and reference
rights, review features, add issues, record a viewport and save the project.
The separate `*.review-project.json` document contains:

- `projectVersion: 1`, `kind: voxkera-review-project`;
- canonical Studio Character v1 text and SHA-256 of its exact exported bytes;
- intake observations, assumptions, rights label and optional raster descriptor;
- 1..24 independently editable review features and up to 64 open/resolved issues;
- up to eight source-bound PNG viewport captures, each with hash and camera/pose;
- a manual decision linked to source and review-context hashes;
- camera, pixel-resolution setting, sampled clip/time and reference overlay alignment;
- source-transition/metadata journal and an agent-correction counter.

Plain recipe import starts a fresh project; validated JSON draft changes and
inspector commands update the current project. Source undo/redo is journaled.
Opening a saved project restores the latest source and the project journal;
the editor's transient undo/redo stacks are not serialized. This is a separate
container around the existing recipe, not a new recipe dialect.

Source edits retain old annotations and images as historical evidence, labelled
stale by source hash. A source change invalidates the decision permanently until
an explicit new decision; undo to the old hash does not silently approve again.
Structural rename/history commands update issue part IDs and navigation paths;
array removals rebase surviving part/socket/clip/track targets by identity. A
deleted target loses its navigation path, while the issue message remains for
explicit resolution. Source undo does not restore discarded navigation metadata.
Changing reference content clears feature results. Reattaching identical omitted
image bytes preserves the review context. Presentation-only camera/overlay
settings do not claim a visual result or change source geometry.

Approval requires a reviewer name, notes, current PNG evidence, passed required
features and no open issues. It is the user's manual record, not a compiler or
automated likeness result. **Imported decisions are always unverified claims**;
matching hashes check consistency, not authenticity. Synthetic test decisions
must never be reported as human acceptance of a real asset.

## Privacy and bounds

Reference image bytes are excluded from export unless the user explicitly selects
**Include reference image bytes in export**. Otherwise the project keeps its hash,
descriptor and alignment and asks to reattach a local image. It never opens paths
or remote URLs from JSON. Accepted references are PNG/JPEG/WebP; headers are checked
before browser decoding. Stored dimensions describe the encoded raster; a decoder
may transpose them for orientation metadata. Image hashes always cover original bytes.

Limits: 24 MB project UTF-8, authoritative v1 source validation, 8 MB reference,
1 MB per viewport PNG, 16 million pixels / 8192 per axis, 24 features, 64 issues,
8 captures and 256 journal records. Journal summaries retain accepted inspector /
agent commands; long summaries are truncated only in the panel, with a visible
notice. Output retains complete records. A full journal rejects new changes;
export before starting a new project. Including every large original/evidence
image together can exceed the export byte ceiling; omit reference bytes or remove
unneeded evidence rather than silently dropping data.

The default budget is eight current-hash agent attempts (configurable 1..32 in a
validated project). Applied, rejected and no-op attempts are counted and journaled.
Manual inspector edits and undo/redo do not consume that counter. A stale base
hash is rejected without consuming the current project budget. This is a bounded local
correction workflow, not an automatic model-generation service or an automatic
judge of whether a visual change improved fidelity.

File import validates source, hashes, closed metadata, journal chain, images and
saved pose before replacing the current workspace. Failed/late imports preserve
newer source/drafts. Text is rendered with textContent; no code, URL fetch, SVG,
ZIP extraction or dynamic imports are driven by project data. Reference object
URLs and decoded bitmaps are released on replacement/disposal.

## Verification

- Unit: immutable round trips, source/context/image hashes, imported/stale manual
  decisions, undo invalidation, journal/correction limits and async conflicts.
- Raster boundary: encoded signatures/dimensions, pixel/byte limits, canonical
  base64, SVG/URL rejection and large nonrecursive decoding.
- Browser: actual upload/download, PNG/JPEG/WebP, opt-in image bytes, evidence and
  feature/issue guards, stale decisions, camera/alignment restoration, invalid
  import isolation, held-read race and no external requests.
- Full CI/tarballs and all browser suites, preserving existing render/Studio.

Logs: `artifacts/ai-native/review-project/{ci-commit,browser-commit,evidence-current}.log`.
[Proof record](evidence/review-project-browser.json) and an
[openable knight project](evidence/knight.review-project.json) are committed.
The example has no original reference bytes and remains **notReviewed**.
Synthetic approval assertions in tests do not constitute a real human evaluation.

![Studio review project with the existing knight](../media/ai-native/studio-review-project.png)

The next audit item after this slice
is the SPEC-22 pilot infrastructure; genuine independent human reviewers and A/B
results are separate requirements.
