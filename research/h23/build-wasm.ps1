param([switch]$IncludeSimd, [switch]$IncludeNative)

$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$output = Join-Path $root 'artifacts/h23'
$crateSource = Join-Path $root 'research/v05/rust'
# Current Cargo normalizes historic lockfile ordering. Build from a copy.
$crate = (New-Item -ItemType Directory -Force (Join-Path $output 'source')).FullName
Copy-Item -LiteralPath (Join-Path $crateSource 'Cargo.toml'), (Join-Path $crateSource 'Cargo.lock') -Destination $crate -Force
$crateSources = (New-Item -ItemType Directory -Force (Join-Path $crate 'src')).FullName
Copy-Item -LiteralPath (Join-Path $crateSource 'src/lib.rs') -Destination $crateSources -Force

$previousRustFlags = $env:RUSTFLAGS
$previousTarget = $env:CARGO_TARGET_DIR
try {
    $variants = @('scalar')
    if ($IncludeSimd) { $variants += 'simd' }
    foreach ($variant in $variants) {
        $env:RUSTFLAGS = if ($variant -eq 'simd') { '-C target-feature=+simd128' } else { '-C target-feature=-simd128' }
        $env:CARGO_TARGET_DIR = Join-Path $output 'target'
        $target = Join-Path $output $variant
        & wasm-pack build --release --no-opt --no-pack --target web --out-dir $target $crate -- --locked
        if ($LASTEXITCODE -ne 0) { throw "V05 $variant build failed with exit code $LASTEXITCODE" }
        $metadata = @{
            rustc = (& rustc --version)
            cargo = (& cargo --version)
            wasmPack = (& wasm-pack --version)
            wasmBindgen = '0.2.106'
            target = 'wasm32-unknown-unknown'
            rustFlags = $env:RUSTFLAGS
            wasmSha256 = (Get-FileHash -LiteralPath (Join-Path $target 'v05_bg.wasm') -Algorithm SHA256).Hash.ToLowerInvariant()
        }
        $metadata | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $target 'build.json') -Encoding Ascii
    }
    if ($IncludeNative) {
        $binarySource = (New-Item -ItemType Directory -Force (Join-Path $crateSources 'bin')).FullName
        Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'native.rs') -Destination (Join-Path $binarySource 'h23-native.rs') -Force
        $env:RUSTFLAGS = $null
        & cargo build --manifest-path (Join-Path $crate 'Cargo.toml') --release --locked --bin h23-native
        if ($LASTEXITCODE -ne 0) { throw "V05 native build failed with exit code $LASTEXITCODE" }
        $native = Join-Path $env:CARGO_TARGET_DIR 'release/h23-native.exe'
        $metadata = @{
            rustc = (& rustc --version)
            cargo = (& cargo --version)
            host = (& rustc --version --verbose | Select-String '^host:' | ForEach-Object { $_.Line.Substring(6) })
            protocol = 'h23-native-grid-rectangles/le-v1'
            nativeSha256 = (Get-FileHash -LiteralPath $native -Algorithm SHA256).Hash.ToLowerInvariant()
            v05SourceSha256 = (Get-FileHash -LiteralPath (Join-Path $crateSource 'src/lib.rs') -Algorithm SHA256).Hash.ToLowerInvariant()
        }
        $metadata | ConvertTo-Json | Set-Content -LiteralPath ($native + '.json') -Encoding Ascii
    }
} finally {
    $env:RUSTFLAGS = $previousRustFlags
    $env:CARGO_TARGET_DIR = $previousTarget
}
