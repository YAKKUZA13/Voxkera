#!/usr/bin/env bash
set -euo pipefail

builder=$1
binding_sha256=$2
nightly=nightly-2025-11-15
target=wasm32-unknown-unknown
thread_flags='-C target-feature=+atomics,+bulk-memory -C link-arg=--shared-memory -C link-arg=--max-memory=1073741824 -C link-arg=--import-memory -C link-arg=--export=__wasm_init_tls -C link-arg=--export=__tls_size -C link-arg=--export=__tls_align -C link-arg=--export=__tls_base'

printf '%s  %s\n' "$binding_sha256" /binding.tar.gz | sha256sum --check
mkdir -p /tmp/binding /tmp/h18
tar -xzf /binding.tar.gz --no-same-owner --strip-components=1 -C /tmp/binding
binding=/tmp/binding/wasm-bindgen
rustup toolchain install "$nightly" --profile minimal --component rust-src --target "$target" --no-self-update
cp -r /src/rust/. /tmp/h18/
cd /tmp/h18
if [[ ! -f Cargo.lock ]]; then
    cargo +"$nightly" generate-lockfile
fi
cp Cargo.lock /out/Cargo.lock

cargo +"$nightly" build --locked --release --target "$target" --target-dir /tmp/plain
"$binding" --target web --out-dir /out/wasm /tmp/plain/"$target"/release/h18.wasm

RUSTFLAGS="$thread_flags" cargo +"$nightly" build --locked --release --target "$target" --target-dir /tmp/threaded \
    --features threaded -Z build-std=panic_abort,std
"$binding" --target web --out-dir /out/rayon /tmp/threaded/"$target"/release/h18.wasm

{
    printf 'Builder: %s (%s)\n\n' "$builder" "$(uname -m)"
    rustup run "$nightly" rustc --version --verbose
    cargo +"$nightly" --version
    "$binding" --version
    printf '\nBinding CLI SHA256: %s\n' "$binding_sha256"
    printf 'Target: %s\n' "$target"
    printf 'Rust flags (threaded only): %s\n' "$thread_flags"
    printf 'Cargo: --locked --release, --features threaded -Z build-std=panic_abort,std for Rayon\n'
    printf 'Binding: --target web\n\n'
    cargo +"$nightly" tree --locked --target "$target" --features threaded
} > /out/versions.txt
