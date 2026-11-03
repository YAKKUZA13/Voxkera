# Asset Streaming & Predictive Preload — исследование, не MVP

## Problem statement

Когда много JSON-рецептов и созданных по ним мешей, initial load может включать network, parse, validate, compile, upload GPU, material creation. Frustum culling устраняет часть draw work, но не network/compile cost. Цель — загрузить только то, что нужно, **до** того, как пользователь увидит объект, и без скачков CPU/GPU.

## Неприемлемое решение

Не пытаться предсказывать будущий gameplay по браузерному call stack: это не будущий execution trace, инструментирование может стоить дороже выгоды, нестабильно и привязано к окружению. Вместо этого явный asset manifest, zones/visibility/camera movement/quest cues и очередь с budget.

## Proposed flow

`scene manifest → dependency DAG → normalized content hashes → priority queue → fetch/validate → compile (worker when safe) → stage GPU upload → instantiate → ref-count/cache → release`. Все стадии измеряются отдельно.

## Manifest proposal

```json
{
  "manifestVersion": 1,
  "zones": [
    {"id":"village","assets":["house-a","tree-a"],"priority":1},
    {"id":"ruins","assets":["wall-b","guardian"],"priority":2}
  ],
  "assets": [
    {"id":"guardian","dialect":"character-v1","path":"./guardian.json","dependencies":[]}
  ]
}
```

Format is a proposal, not parseable by current `engine-recipe`. P4 compile step should validate manifest and hash content.

## Scheduler FSM

`UNLOADED → QUEUED → FETCHING → PARSING → VALIDATING → COMPILING → GPU_READY → ACTIVE → CACHED → EVICTED`; `FAILED/CANCELLED` possible from any async stage. Each transition timestamped for profiling. Abort pending fetch on zone exit, but shared resource in use cannot be disposed. Limit concurrent fetch and concurrent mesh compilation; tune per device capabilities.

## Priority signals

- visibility now > imminent known event > nearing camera frustum > background predicted path;
- distance/velocity/heading; scene transition/teleport/cutscene metadata;
- total bytes, estimated compile cost and current memory budget;
- avoid starvation: aging queue priorities and caps.

Do not use exact «time x» from speculative browser instrumentation; explicit game event `zone:approaching` is reliable. Hand off asset manager event wiring to consumer game.

## Cache design

- immutable recipe cache by contentHash;
- compiled geometry cache by contentHash + compiler version + material/flags;
- Babylon template reuse/ref-count; instances can be disposed independently;
- active target vs cold cache, GPU resource ownership explicit;
- `releaseZone` must decrement references and not free a texture/mesh used by another zone.

## Alternatives to JSON per object

`JSON→ gzip/brotli chunks`, build-time bundle manifest, binary `GLB` export (if implemented, loss caveats), shared geometry palette/meshes, meshoptimizer on meshes. glTF is an efficient delivery format, **not** Voxkera authoring source and not streaming protocol. Any export needs semantic sidecar if scene editing/rig metadata should be retained.

## Benchmark matrix

| Axis | Cases |
|---|---|
| loading | eager, lazy, predictive |
| world size | 50, 500, 5000 instances; unique recipes separately |
| network | fast/4G/high-latency, cold/warm cache |
| camera path | slow walk, fast sprint, teleport, repeated zone oscillation |
| device | desktop mid-tier, mobile slow CPU, integrated GPU |
| rendering | draw call count, GPU upload, culling enabled/disabled |

Collect FCP/TTI proxy (interaction-ready), bytes requested, peak heap and estimated GPU resources, 95p/99p frame time, main-thread Long Tasks (>50ms), time until first visible asset, late popup count, cache hit. Repeat each configuration ≥10 runs with confidence intervals. Inspect load failures and thermal drift.

## Go/No-go

Ship predictive scheduler only if it improves p95 transition stutter/initial loading over *well-implemented lazy* on meaningful worlds, with acceptable memory and debugging cost. Document override `preloadZone`, `pinAsset`, `evictAsset` and fallback behavior. Treat target thresholds as experiment criteria, not measured fact.
