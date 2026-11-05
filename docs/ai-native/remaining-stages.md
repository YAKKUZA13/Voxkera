# Remaining staged work

Original objective: follow the AI-native specification in order, complete a
reviewable result for each step, and commit each verified step without coauthor
trailers. E0–E3 and E4-01/02/03 have minimum working slices; broader specification
requirements remain. E4-04 is a conditional reuse gate.
Preserve the pre-existing publishing.md and Tower main.ts/roadmap edits.

**Current queue and coverage:** [full specification audit](spec-coverage-audit.md).
The following list records the earlier backlog pass. It is not the remaining
product backlog: the broader scene editor, independent evaluation and production
runtime asset/zone scheduling still need
work. SPEC-08/20 multi-pass review and the generalized quarter-pose matrix are
implemented (render-review.md). The audit's review-project / correction-state
step is also implemented (review-project.md). SPEC-22 pilot infrastructure is
prepared (evaluation-pilot.md); real trials/human review await registration.
Source animation, structural part/socket editing and exact split/merge are
implemented (studio.md, studio-structure.md, studio-topology.md). Continue with
the broader Scene Studio step; the new-asset playable consumer is implemented
in Copper Relay (game-consumer.md).

1. E4-04: REVIEWED, extraction not triggered; one real production consumer.
2. E5-01: PARTIAL against full image-study protocol. Classify observed feature failures; prepare ten owned, controlled
   geometry reference probes; rank two candidates without inventing user scores.
3. E5-02: COMPLETE as isolated local research branch/worktree, bounded deterministic tapered
   sweep, equivalent v1 baselines, geometry/size/work/time data and real renders.
   Do not merge a new primitive into Character v1.
4. E5-03: RFC COMPLETE, versioned dialect/migration/capability design grounded in the spike;
   explicitly separate measured synthetic geometry from human/reference fidelity.
5. E5-04: REVIEWED, patch layer not triggered by current demand/compile costs.
   Reopening criteria and measurements are recorded in voxel-patch-decision.md.
6. E6-01 / WO-06: COMPLETE local controlled eager/lazy/predictive experiment for 50/500/5000
   instances, shared/unique assets, identical events and stage measurements.
   Record unsupported GPU/device measurements honestly; report data and graphs.
7. E6-02/03: COMPLETE local manifest/hash/compiled cache and resource leases,
   cancellation/ref counting/budgets, including real backend-instance teardown.
   No unmeasured production game scheduler integration.
8. E6-04: COMPLETE optional gzip/Brotli source-delivery prototype with explicit
   loss/provenance sidecar and bounded exact decoding. GLB conversion deferred.

After each checkpoint: re-read this objective, update evidence/status, run the
checks appropriate to the change, commit that stage, continue to the next ready
stage. Conditional gates have an explicit decision, not fabricated completion.

## Outcome and remaining gates

The earlier pass through E6-04 produced committed implementations, research
results and explicit conditional decisions. It did not close all requirements
in the complete SPEC pack. See spec-coverage-audit.md for missing functionality
and development-progress.md for commit IDs and evidence. The E5 prototype remains on research/e5-geometry, with no new
production shape dialect. The E6 helpers remain outside package exports.

The specification does not make these local results a published 0.2 release.
Open conditions: a second real scene-generator consumer for E4-04 promotion;
the full independent image/AI evaluation from SPEC-22; new geometry schema/editor
and whole-source migration gates from the E5 RFC; consumer-specific scheduler
integration with wrong-hint stress; physical mobile/integrated-GPU measurements,
upload-only GPU evidence and the full device/network matrix from SPEC-13.
No current evidence justifies automatically adding voxel brushes or GLB export.
