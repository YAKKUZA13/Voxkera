#!/usr/bin/env bash
set -euo pipefail

builder=$1
cli_sha=$2
toolchain=nightly-2025-11-15
target=wasm32-unknown-unknown
threads='-C target-feature=+atomics,+bulk-memory,-simd128 -C link-arg=--shared-memory -C link-arg=--max-memory=1073741824 -C link-arg=--import-memory -C link-arg=--export=__wasm_init_tls -C link-arg=--export=__tls_size -C link-arg=--export=__tls_align -C link-arg=--export=__tls_base'

printf '%s  %s\n' "$cli_sha" /binding.tar.gz | sha256sum --check
mkdir -p /tmp/binding /tmp/v05
tar -xzf /binding.tar.gz --no-same-owner --strip-components=1 -C /tmp/binding
binding=/tmp/binding/wasm-bindgen
rustup toolchain install "$toolchain" --profile minimal --component rust-src --target "$target" --no-self-update
cp -r /src/rust/. /tmp/v05/
cd /tmp/v05

RUSTFLAGS='-C target-feature=-simd128' cargo +"$toolchain" build --locked --release --target "$target" --target-dir /tmp/plain
"$binding" --target web --out-dir /out/scalar /tmp/plain/"$target"/release/v05.wasm
RUSTFLAGS='-C target-feature=+simd128' cargo +"$toolchain" build --locked --release --target "$target" --target-dir /tmp/simd
"$binding" --target web --out-dir /out/simd /tmp/simd/"$target"/release/v05.wasm
RUSTFLAGS="$threads" cargo +"$toolchain" build --locked --release --target "$target" --target-dir /tmp/rayon \
    --features threaded -Z build-std=panic_abort,std
"$binding" --target web --out-dir /out/rayon /tmp/rayon/"$target"/release/v05.wasm

{
    printf 'Builder: %s (%s)\n' "$builder" "$(uname -m)"
    rustup run "$toolchain" rustc --version --verbose
    cargo +"$toolchain" --version
    "$binding" --version
    printf 'CLI SHA256: %s\nTarget: %s\n' "$cli_sha" "$target"
    printf 'Scalar: -simd128\nSIMD: +simd128\nRayon: %s\n' "$threads"
    sha256sum /out/{scalar,simd,rayon}/v05_bg.wasm
} > /out/versions.txt
