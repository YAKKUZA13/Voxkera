# E6-01 / WO-06: measured streaming experiment

360 actual browser trials, 36 configurations with ten repeats each, completed on
2026-11-04. Raw trials and summary are committed under `research/e6/results/`;
the gzip file is lossless compressed NDJSON, not an opaque asset format.
`research/e6/README.md` documents the runnable harness, events, reuse and metrics.
All policies use the same source hashes, placements, camera events and content
reuse. Twelve representative final canvases match byte-for-byte across policies.
Each trial releases all owned meshes/nodes/materials before its browser context
closes. No scene, scheduler or gameplay changes were made in Tower.

## Results

Medians over ten trials; initial time is the timed asset-ready phase, after page
JS and manifest delivery, not page FCP. Shared worlds use up to eight real repo
characters (including the knight), 25 actors per active zone, 150 ms dwell and
controlled 60 ms localhost response delay. All modes retain compiled content;
eager creates the complete world, lazy creates the active zone, predictive also
prepares content for an explicit next-zone hint.

| Instances | Eager initial ms | Lazy initial ms | Predictive initial ms | Lazy transition p95 ms | Predictive transition p95 ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| 50 | 246.2 | 200.3 | 198.2 | 136.9 | 67.0 |
| 500 | 1,349.5 | 204.7 | 204.5 | 136.9 | 62.0 |
| 5000 | 9,966.3 | 199.7 | 193.0 | 138.0 | 67.5 |

At 5000 shared actors eager creates 43,820 meshes. Observed Chrome heap medians
are about 2,366 MiB eager versus 39 MiB lazy / 32 MiB predictive for this trace.
These are sampled Chrome heap reports, not exclusive driver memory or exhaustive
peaks. Lazy correctly avoids content that the camera never visits; this is not a
claim that all 5000 actors fit in those smaller memory figures simultaneously.

At 500 actors, predictive reduces the trial transition-p95 median by 54.7% in
the controlled 60 ms walk case and 60.4% at 180 ms response latency. With a warm
template cache it changes by -0.7%; unexpected teleport without a hint changes by
-0.2%. The benefit depends on a useful preload signal and cold content, not the
name of the policy. The unique-source control separately uses one small colored
marker recipe per actor at 0 ms added delay; it is not 5000 artist-made characters.

![Measured streaming comparison](../media/ai-native/e6-streaming-comparison.png)

The standalone Matplotlib figure includes deterministic bootstrap 95% intervals
over ten trial-level metrics. These describe repeated fixed-world measurements,
not population/device generalization or a confirmatory multi-case study.

## Stage evidence and limits

Per-asset fetch, SHA-256 verification, JSON parse, public validation, compiler
call, template CPU/buffer submission and instance creation timings are retained.
Concurrent per-asset timing sums are not critical-path wall time. Frame intervals,
Long Tasks, last-known driver whole-frame samples, body bytes, content reuse,
observed heap and estimated geometry buffers are also recorded. The public
compiler includes its own validation, matching the measured host path.

Environment: Node 24.13.0, Windows 10.0.19045, Chromium 156.0.8078.80,
WebGL2 / ANGLE SwiftShader, canvas 960×600 at DPR 1. GPU upload-only timing is
unavailable; template timing measures CPU meshing/buffer submission, while driver
query values sample entire software-rendered frames and can repeat between
fresh results. No physical GPU/device result is inferred. Network delay does
not emulate bandwidth/loss/real 4G. The complete network/device cross-product
from SPEC-13 remains a release/research extension, not claimed by these trials.

The matrix covers 50/500/5000 shared/unique controls plus 500-actor sprint,
teleport, oscillation, warm-cache, 0 ms and 180 ms cases. A fresh browser context
per trial, fixed assets/events and seeded shuffled policy order reduce reuse/order
bias. Input/build/harness hashes and raw samples preserve reproducibility.
Captured sources remain strict v1; no call-stack instrumentation is used.

## Go / no-go

**Go** for bounded content-addressed manifest/cache tooling and explicit resource
ownership/cancellation experiments (E6-02/03). There is measured local value in
loading only active content and preparing a known next zone. **No automatic game
scheduler integration or universal predictive claim** follows from software
rendering, perfect explicit hints and a limited device/network matrix. Require
consumer integration, wrong-hint/cancellation stress, budget validation and real
device traces before making that production decision.

## Post-measurement reproducibility guard

The 360-trial evidence remains from source commit `61da0e5`; it has not been
replaced by later cache/compression experiments. A subsequent runner guard now
checks Node, OS/CPU, browser, compiler/harness and actual graphics capabilities
before resuming or appending trials. It preserves the original environment file
and rejects missing/mismatched provenance. A real three-policy smoke run, a
successful unchanged-environment resume and a changed-browser rejection passed;
the rejection left metadata and trials byte-identical. Logs are under
`artifacts/ai-native/e6-04/resume-*.log`. These smoke timings are not added to the
360-trial performance dataset. Older evidence is read-only; its older harness
identity cannot be resumed with the changed runner.
