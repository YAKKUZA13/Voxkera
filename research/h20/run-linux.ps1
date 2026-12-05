param([string]$TagPrefix = 'linux-chromium')

$ErrorActionPreference = 'Stop'
if ($TagPrefix -cnotmatch '^[a-z0-9-]+$') { throw 'Invalid H20 tag prefix' }
$research = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$image = 'mcr.microsoft.com/playwright@sha256:2f05f8a734509a7b3f26a912639488ee08f58a7b292d14d62271bcff9038768f'
npm.cmd --prefix (Join-Path $PSScriptRoot 'linux') ci --ignore-scripts --no-audit --no-fund
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
New-Item -ItemType Directory -Force -Path (Join-Path $PSScriptRoot 'artifacts') | Out-Null
$mounts = @(
  '--mount', "type=bind,source=$research/h20,target=/lab/h20,readonly",
  '--mount', "type=bind,source=$research/h15,target=/lab/h15,readonly",
  '--mount', "type=bind,source=$research/h20/artifacts,target=/lab/h20/artifacts"
)
foreach ($cache in @('stock', 'both-off')) {
  docker.exe run --rm --init --network none --cpus 3 --shm-size 1g @mounts $image node /lab/h20/measure.mjs `
    --engine=chromium --playwright=/lab/h20/linux/package.json --mode=unique "--cache=$cache" `
    "--tag=$TagPrefix-$cache" --seconds=90 --sample=30 '--snapshots=0,30,90,gc'
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}
