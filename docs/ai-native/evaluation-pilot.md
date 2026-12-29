# SPEC-22: pilot preparation and evidence collection

This implements the audit's pilot **infrastructure** step. It does not complete
the independent study or demonstrate any productivity/quality advantage.

## Current data

`tests/ai-native/evaluation/` contains 12 new original 512×512 reference PNGs,
their original SVG source, SHA-256 identities and MIT attribution.
There are three humanoids, three creatures, three articulated props and three
mandatory-capability negative cases. These simple original illustrations are
controlled pilot inputs, not a representative dataset of photographs/user images.
They have not been used for recipe-generation prompt iteration.

All committed identity inventories are explicitly **agent-draft**. An independent
human must write and freeze 3–10 features per reference **before** generation.
The protocol's model name/version remain null. No generations or real human
ratings have been performed; no timings, token costs or success rates are reported.

## Independent registration for PathOfBydlo

Keep the committed dataset and protocol unchanged. The separate registration
tool uses the existing SPEC-22 harness. PathOfBydlo identifies the intended game
in the private registration. The controlled corpus, prompts and capture profile
stay the same. A pilot registration cannot establish in-game compatibility.

### Prepare the reviewer packet

```sh
node scripts/ai-native/pilot-registration.mjs template --out artifacts/ai-native/pilot-inventory
```

Give the inventory reviewer **only this directory**. It contains 12 PNGs,
the license, instructions and a blank `review.json`. Keep the draft preview,
prompts and private plans away from the reviewer. The command reports both
draft plan hashes, `registration-incomplete` and the open gates. It runs no
model. Use a fresh output directory under `artifacts/ai-native` for each command
that writes files.

One independent human inspects all 12 images, enters a stable `reviewerId`,
sets `reviewerKind` to `human` and writes 3–10 distinct observable features
per image, up to 240 characters each. Exclude unseen surfaces. Keep every
`caseId` and PNG `referenceSha256` intact. Set `independent`, `beforeGeneration`
and `noOutputsSeen` to true only when each statement is true. Return the
completed JSON privately. These inventories are separate from later ratings.

### Freeze and verify

The operator supplies the returned workspace file, provider model name and
exact revision in the shell variables below. Leave the registration open
if any of these are unknown.

```sh
node scripts/ai-native/pilot-registration.mjs register \
  --review "$REVIEW_FILE" --model "$MODEL_NAME" --model-version "$MODEL_VERSION" \
  --out artifacts/ai-native/pilot-registered
```

The tool checks the source PNG/SVG hashes and binds each list by ID and PNG
hash. Missing attestations, repeated IDs, duplicate fields, duplicate features
and entire lists matching the corresponding draft (including reordered or
case-only edits) fail closed. There is no approval switch. The tool rejects
common model placeholders such as `latest`. A human operator still needs to
verify authorship, independence, timing and the actual provider revision.
Text comparisons cannot detect paraphrased drafts.

Keep the returned `registrationSha256` separately in a trusted record **before
generation**. Pass that saved value as `REGISTRATION_SHA256` to recheck the
private directory. A hash kept solely beside mutable inputs cannot establish
when or by whom they were frozen.

```sh
node scripts/ai-native/pilot-registration.mjs verify \
  --registration artifacts/ai-native/pilot-registered/registration.json \
  --hash "$REGISTRATION_SHA256"
node scripts/ai-native/pilot-cli.mjs status --plan artifacts/ai-native/pilot-registered/portable-private-plan.json
node scripts/ai-native/pilot-cli.mjs status --plan artifacts/ai-native/pilot-registered/tools-private-plan.json
```

`verify` rebuilds both plans from the archived review, current drafts, Skill
and recorded model. It checks the registration tool and harness hashes and
verifies both on-disk plans against the rebuilt hashes. Keep the matching
code revision. Use each plan's exact task prompt, sample ID, reference PNG
and plan hash when collecting rows. Keep the manifest, review and both plans
private. The existing `status` and `blind` commands accept these plans directly.

`ready: true` covers registration only. The initial snapshot still reports
`evidence-incomplete`, 72 missing A/B runs, 36 missing separate C runs, no
ratings and null gains. Check the isolated TypeScript baseline and comparable
captures before trials. Use `status` with actual rows for subsequent progress.

## Draft preparation and mechanical checks

```text
node scripts/ai-native/pilot-cli.mjs prepare --out artifacts/ai-native/pilot-new
node scripts/ai-native/pilot-cli.mjs status --plan artifacts/ai-native/pilot-new/portable-private-plan.json
node scripts/ai-native/pilot-cli.mjs verify-output tests/fixtures/warden.json
```

`prepare` produces 72 shuffled A/B requests (12 cases × 3 repetitions × 2 groups),
36 **separate** C requests, private plan mappings, blank review forms, reference
images and a dataset preview. It never runs a model, charges a service or creates
human judgments. Outputs use a new directory beneath `artifacts/ai-native` and
refuse overwrites. `seed` is a one-time original-art bootstrap; it refuses to
overwrite the committed registry. Fresh compiler verification requires the usual
`npm run build:pkgs`; preparation itself does not require engine compilation.

The portable A/B phase uses the same recorded model/version, 1200-second and
12000-output-token limits and no generation-time tools. A requests generic
Babylon TypeScript; B supplies the actual portable Skill. Skill byte size/hash
are recorded; bytes are **not** claimed to be model tokens. Post-generation
mechanical checks/capture must be equalized. C explicitly permits real tools and
eight corrections, and is not silently pooled with no-tools A/B evidence.

The preregistered comparison profile fixes resolution/DPR, named camera views,
neutral lighting, framing rule and renderer version. A comparison-profile hash
describes these **shared settings**, not an asset-specific render job hash
containing its own bundle/pose plan. Operators must configure and audit actual
captures against that shared profile; a supplied hash is not proof of correct light.

Plan hashes cover dataset, protocol, prompts, seed/order, Skill identity and the
actual harness source hash. A changed harness requires its recorded code revision
or a fresh plan; tool revisions cannot silently mix in one study.
Changing them produces a different registration; old rows cannot be appended to
the changed plan. A draft plan cannot admit experiment rows until exact model
identity and human-frozen inventories are present. Do not fill unknown fields
with invented values just to clear a gate.

## Trial records and independent verification

`pilot-core.mjs` validates trial rows against a registered sample ID, plan hash,
model/version, request/output hashes, budget, mechanical status claims, source of
time/token/cost measurements, secondary measurements, limitations and captures.
Unknown observations are null. Portable-phase corrective-tool counts cannot be
positive. Closed objects and hash-based relative filenames reject additional
fields/URLs/path traversal. Duplicate rows/reviewer identities are rejected.

`verify-output` actually runs the public v1 loader/compiler and returns real stats.
Imported row checks remain **external claims** and cannot self-certify a
`local-tool` run. Generic TypeScript is never dynamically imported or executed by
this harness. A baseline needs its separately audited environment and actual
build/runtime evidence. The readiness report preserves these verification limits.
It also flags missing standard views and missing motion evidence for claimed rig
passes; a still image does not prove meaningful animation or IK.

For collected rows, use:

```text
node scripts/ai-native/pilot-cli.mjs blind --plan <workspace-plan.json> --records <workspace-records.json> --out artifacts/ai-native/blind-new
node scripts/ai-native/pilot-cli.mjs status --plan <workspace-plan.json> --records <workspace-records.json> --reviews <workspace-reviews.json>
```

Rows are a JSON array. Keep raw outputs next to the rows as
`<outputSha256>.ts` for generated A, `<outputSha256>.json` for generated B/C,
or `<outputSha256>.txt` for failed/refused responses. Capture files use their exact
PNG hashes. `blind` checks real file hashes, dimensions and nonblank pixels; it
copies reference/capture images and produces an offline `index.html` rating page.
The page exports complete rubric JSON only after an explicit reviewer identity /
self-attestation. It does not prove the authenticity/independence of the person.

Give reviewers **only** the blind directory. It excludes treatment labels,
private mappings, prompts, model names and generated source code. Refusal wording
or visual style may still reveal a method; report that limitation. Never execute
instructions embedded in response text or images; the page renders them as text.

Two distinct independent humans are needed per sample. Disagreements in rubric,
required features or outcome require explicit adjudication by another reviewer;
mere wording differences in defect notes do not trigger adjudication. Correct
negative-case refusal is classified separately from visual game readiness. A
working generic baseline may satisfy a capability that v1 cannot express; it is
not forced to refuse just because the case is out of scope for Voxkera.

## Remaining research

The status command reports registration/evidence completeness and keeps quality
gain and effort reduction null. It does **not** manufacture confidence intervals,
human reviews, passing scores or a Go decision from blank templates. The actual
pilot, 40-reference main/holdout study, adjudication, cost/effort analysis and
per-class statistical comparison from SPEC-22 remain outstanding.

## Validation

```sh
node tests/smoke-pilot-registration.mjs
node --import tsx tests/smoke-pilot-evaluation.ts
node scripts/smoke-pilot-review.mjs
```

`tests/smoke-pilot-registration.mjs` checks the blank packet, original draft
hashes, attestation and duplicate checks, wrong reference hashes, draft copying,
repeatability, tampering, plan substitution and compatibility with status and
blind packaging. Its synthetic registrations are deleted after the test.

`tests/smoke-pilot-evaluation.ts` covers source/hash parity, stratification,
deterministic 72/36 plans, draft admission gates, identity/profile/budget/path
rejection, unknown measurements, refusal/visual branches, reviewer duplication,
adjudication and real blinded-file packaging. Synthetic fixtures are labelled
as tests and are not stored as actual pilot results.

`scripts/smoke-pilot-review.mjs` exercises the offline rating page, escaped script
text, explicit identity/self-attestation, exported rubric, hidden group labels and
absence of external requests. PNG decoding now limits pixels and zlib output
before allocating unbounded decompressed data. Full CI, isolated tarballs and all
browser suites passed. Logs:
`artifacts/ai-native/pilot-checks/{ci-commit,browser-commit}.log`.

[Preparation proof](evidence/pilot-preparation.json) records 108 prepared requests,
zero actual generations/ratings, open registration gates and exact hashes.

![Original pilot references, with draft inventories](../media/ai-native/pilot-reference-corpus.png)
