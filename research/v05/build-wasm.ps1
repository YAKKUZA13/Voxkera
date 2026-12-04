$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$root = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$builder = 'docker.io/library/rust@sha256:5b9332190bb3b9ece73b810cd1f1e9f06343b294ce184bcb067f0747d7d333ea'
$binding = 'wasm-bindgen-0.2.106-x86_64-unknown-linux-musl.tar.gz'
$sha256 = '3f3e7ae0c0a7448fcb00e9fc284477e0315ac0f1ff8328f32f6bf9ac7fe4b02c'
$output = (New-Item -ItemType Directory -Force (Join-Path $root 'artifacts/v05/wasm')).FullName
$tooling = (New-Item -ItemType Directory -Force (Join-Path $root 'artifacts/v05/toolchain')).FullName
$archive = Join-Path $tooling $binding
if (-not (Test-Path -LiteralPath $archive)) {
    Invoke-WebRequest -UseBasicParsing -TimeoutSec 60 -Uri "https://github.com/wasm-bindgen/wasm-bindgen/releases/download/0.2.106/$binding" -OutFile $archive
}
if ((Get-FileHash -LiteralPath $archive).Hash -ne $sha256) { throw 'Unexpected wasm-bindgen archive SHA256' }
$dockerArgs = @(
    'run', '--rm', '--platform', 'linux/amd64', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
    '--mount', "type=bind,source=$PSScriptRoot,target=/src,readonly",
    '--mount', "type=bind,source=$archive,target=/binding.tar.gz,readonly",
    '--mount', "type=bind,source=$output,target=/out",
    $builder, 'bash', '/src/build-wasm.sh', $builder, $sha256
)
& docker.exe @dockerArgs
if ($LASTEXITCODE -ne 0) { throw "V05 container build failed with exit code $LASTEXITCODE" }
