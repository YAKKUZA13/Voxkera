# E6-03: bounded resource ownership and cancellation

The E6-01 experiment justifies bounded loading and template reuse. The local
`research/e6/resource-leases.mjs` implements ownership separately from source
validation/CPU compilation in E6-02. It is experimental tooling, outside engine
exports. No game prediction scheduler or production streaming integration is added.

Each cache belongs to one renderer context. Callers use explicit keys containing
context, compiler identity and content identity. `acquire(key)` returns a promise
and an idempotent release function. Concurrent owners share one physical load;
releasing one owner does not cancel another. Releasing the last pending owner
aborts its controller. A late result from a factory ignoring cancellation is
disposed and cannot refill the cache. Its physical concurrency slot and estimated
reservation remain charged until the factory settles.

Ready resources retain their weight until disposal succeeds. Conservative
preflight reservations and actual returned weights enforce entry/byte limits;
LRU eviction considers only resources without owners or backend users. Under an
underestimate, the new result is disposed if admission would evict a live owner.
`close()` prevents new leases and retires resources while preserving existing
owners. Backend `inUse()` guards, such as `template.liveInstances > 0`, retain
weights for instances that outlive their leases; call `collect()` after those
instances are disposed. Disposal failures remain observable and charged, with
retry via close/collect. A failed orphan cleanup closes admission.

Factories own all partial allocations until returning a valid resource and must
clean up on failure. Returned resources must initially have no external users.
Factories must cooperate with abort between stages; synchronous compilation is
not preemptible. A resolved factory promise is not a GPU-readiness guarantee.
Byte weights are host estimates for the represented resource, not measurements
of total scene memory or driver VRAM. Use conservative estimates and an explicit
deadline for remote/stalled work.

Validation: `tests/smoke-resource-leases.ts` exercises shared cancellation,
ignored-abort orphan cleanup, physical concurrency, conservative/actual budgets,
live-owner eviction rejection, retries, disposer failure and real public Babylon
templates under NullEngine. The latter checks independent actors, an actor
outliving its lease and eventual zero meshes/nodes/materials/retained bytes.
Full CI including isolated npm tarball consumers passed; local log:
`artifacts/ai-native/e6-03/ci.log`. This ownership test does not establish browser
GPU timing or real-device performance; those limits remain in streaming-benchmark.md.
