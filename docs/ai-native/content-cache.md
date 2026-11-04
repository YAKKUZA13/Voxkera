# E6-02: bounded content manifest and compiled-source cache

The local tooling module `research/e6/content-cache.mjs` implements a strict
asset catalog and immutable CPU cache using public Character v1 APIs. It is
separate from the E4 ritual composition and the E6-01 experiment configuration;
it introduces no new fields into an engine recipe and is not a public npm API.

`buildAssetManifest` validates source with `loadCharacterRecipe`, preserves array
order, sorts object keys and emits deterministic UTF-8 JSON plus newline. Different
whitespace/key order aliases share one normalized SHA-256 body. Exact hash paths
are `./assets/<sha256>.json`; arbitrary URLs/traversal and unsupported dialects
are rejected. Metadata declares the normalization version, compiler package
version, schema hash and actual compiled-artifact hash. The cache requires a
matching identity supplied by its trusted host, not just an unverified manifest.

The catalog validates unique asset IDs, bounded dependency arrays, missing links,
cycles and conflicting content aliases. Iterative ordering handles a 5000-node
dependency chain without recursive graph traversal. Dependencies load before a
requested asset; these catalog links do not implicitly attach models or mutate
Character source.

| Limit | Default / host ceiling |
| --- | --- |
| Manifest | 4 MB, 5000 assets, 32 dependencies per asset |
| Source bodies | 1 MB each, 16 MB total unique content |
| Compiled cache | 64 entries, 64 MiB estimated retained weight |
| Concurrent distinct loads | 6 by default, configurable up to 64 |
| Stream fragments | at most 4096; exact byte count and bounded preallocated buffer |

The cache verifies byte count and SHA-256 before parsing, enforces canonical
source and uses the real v1 validator/compiler. Per-content pending loads are
deduplicated. Success values are frozen, LRU eviction drops only CPU cache
references, failures are not cached, and clearing an in-flight generation cannot
repopulate stale content. Physical in-flight counts remain bounded even if a
loader ignores abort after clear. Estimated weight is source bytes plus a
conservative per-voxel accounting unit; it is not a measurement of total JS/GPU
memory or memory still owned by callers after eviction.

`fetchLocalAsset` is an optional explicit loopback HTTP adapter with abort,
Content-Length/stream-size checks and a fragment-work ceiling. The module does
not initiate remote network access on its own. A loader must enforce its own
deadline for a stalled connection. Cancellation of GPU/live-instance ownership
belongs to the next resource-lease layer, not a first caller's network signal.

`tests/smoke-content-cache.ts` passes canonical alias reuse, immutable results,
different compiler identities, strict paths/DAG/ceilings, tampered bytes,
invalidation races, LRU reload, actual concurrency admission, deep dependency
chains, bounded streams and remote-origin rejection. Full CI / packed consumers
passed; the final hash-stage invalidation guard also passed the targeted test.
This helper is independently verified tooling; the 360-trial E6-01 data describes
its recorded benchmark implementation at commit `61da0e5`, not new performance
measurements of this later cache module. Tower is not switched to a scheduler.
