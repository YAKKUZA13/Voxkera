# E6-04: lossless compressed source delivery

Decision: implement the SPEC-13 gzip/Brotli chunk alternative as local tooling.
`research/e6/compression.mjs` packages the E6-02 content manifest and one compressed
binary chunk per unique Character v1 source hash. It does not add an engine
format, public export or GLB conversion. GLB remains deferred until a concrete
delivery consumer and explicit tests for hierarchy, pivots, sockets, clips,
materials and semantic sidecars justify that separate conversion.

The versioned sidecar contains the original normalized-source manifest, codec,
source SHA-256/bytes, compressed SHA-256/bytes, exact hash-based relative paths
and `losses: []`. gzip uses level 9; Brotli uses quality 5. Compression preserves
the exact canonical UTF-8 source bytes. E6-02 normalization happens **before**
packaging: whitespace and object-key ordering from the original input file are
not preserved. Array order and all validated v1 semantics are retained.

Decoding verifies metadata, exact compressed lengths and hashes, bounded output,
exact source lengths and hashes, canonical text and the real public Character v1
loader. Host limits are 1 MB decoded per asset, 16 MB unique decoded sources,
5000 asset descriptors, 20 MB total encoded chunks and 8 MB sidecar metadata.
Decompression sets `maxOutputLength` before decoding. Unknown fields/codecs,
missing/duplicate content, arbitrary paths and declared semantic losses fail.
The API operates on supplied maps of bytes; metadata cannot initiate filesystem
or network reads. Hashes ensure consistency, not authenticity of an untrusted
publisher; the host retains the trusted compiler identity check from E6-02.

## Measured corpus

The four actual E1 recipes (courier, ray, lantern, knight) round-trip exactly.
Evidence including source/compiler identities and individual chunk sizes is in
`research/e6/results/source-compression.json`.

| Codec | Canonical JSON bytes | Compressed chunk bytes | Sidecar bytes | Total delivery bytes |
| --- | ---: | ---: | ---: | ---: |
| gzip level 9 | 43,447 | 8,342 | 3,140 | 11,482 |
| Brotli quality 5 | 43,447 | 7,697 | 3,142 | 10,839 |

Payload reduction is 80.8% and 82.3%, respectively. Counts include each content
once; sidecar is pretty-printed JSON. This is a source-size comparison, not a
measurement of network latency, compilation, animation, GPU upload or frame rate.
No production runtime scheduler was modified, and E6-01 timings were measured
with the earlier benchmark loader rather than this compression module.

Reproduce after `npm run build:pkgs`:

```text
node research/e6/run-compression.mjs --out artifacts/ai-native/e6-04-new
node --import tsx tests/smoke-source-compression.ts
```

The runner refuses to overwrite an evidence directory. Local generated packages
are in `artifacts/ai-native/e6-04/{gzip,brotli}/`. Tests include aliases, deterministic
output, both exact round trips, corrupt/truncated bytes, unsafe paths, explicit
loss rejection, a correctly hashed compressed expansion exceeding the declared
output limit, and correctly hashed compressed data with the wrong source hash.
Full CI including isolated tarball consumers passed; log: `e6-04/ci.log`.
