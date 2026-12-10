param(
  [Parameter(Mandatory = $true)][string]$GameBefore,
  [Parameter(Mandatory = $true)][string]$GameVendor,
  [Parameter(Mandatory = $true)][string]$GameCurrent,
  [Parameter(Mandatory = $true)][string]$Output,
  [int]$Blocks = 7,
  [int]$Seconds = 12,
  [switch]$ReuseBuilds
)

$ErrorActionPreference = 'Stop'
$out = [IO.Path]::GetFullPath($Output)
New-Item -ItemType Directory -Force -Path $out | Out-Null
$root = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$manifest = Join-Path $root 'artifacts/packages/manifest.json'
if (!$ReuseBuilds) {
  Push-Location -LiteralPath $root
  try {
    npm.cmd run pack:artifacts
    if ($LASTEXITCODE) { throw 'Voxkera artifact build failed' }
  } finally { Pop-Location }

  foreach ($game in @($GameVendor, $GameCurrent)) {
    Push-Location -LiteralPath $game
    try {
      if ($game -eq $GameCurrent) {
        node scripts/link-voxkera-artifacts.mjs $manifest
        if ($LASTEXITCODE) { throw 'Packaged Voxkera could not be linked' }
        npm.cmd install --ignore-scripts --no-audit --no-fund
        if ($LASTEXITCODE) { throw 'Packaged Voxkera could not be installed' }
      }
      node (Join-Path $PSScriptRoot 'pathofbydlo-prepare.mjs') .
      if ($LASTEXITCODE) { throw "Cannot prepare gameplay instrumentation in $game" }
      node (Join-Path $PSScriptRoot 'pathofbydlo-assets.mjs') .
      if ($LASTEXITCODE) { throw "Cannot prepare asset controls in $game" }
      npm.cmd run build | Select-Object -Last 3
      if ($LASTEXITCODE) { throw "Cannot build $game" }
    } finally { Pop-Location }
  }
}
Push-Location -LiteralPath $GameCurrent
try {
  $ErrorActionPreference = 'Continue'
  npm.cmd run verify 2>&1 | Tee-Object -FilePath (Join-Path $out 'current-verify.log') | Select-Object -Last 14
  if ($LASTEXITCODE) { throw 'Packaged Voxkera game verification failed' }
} finally {
  $ErrorActionPreference = 'Stop'
  Pop-Location
}

$arms = @(
  @{ Label = 'vendor-eager'; Game = $GameVendor; Assets = 'eager' },
  @{ Label = 'current-eager'; Game = $GameCurrent; Assets = 'eager' },
  @{ Label = 'current-visible'; Game = $GameCurrent; Assets = 'visible' }
)
for ($block = 0; $block -lt $Blocks; $block++) {
  $env:WAVE_D_BLOCK_OFFSET = "$block"
  for ($position = 0; $position -lt $arms.Count; $position++) {
    $arm = $arms[($position + $block) % $arms.Count]
    Push-Location -LiteralPath $arm.Game
    try {
      node --import tsx scripts/wave-d-run.mjs "--output=$out" "--label=$($arm.Label)" "--assets=$($arm.Assets)" "--seconds=$Seconds"
      if ($LASTEXITCODE) { throw "Game replay failed for $($arm.Label) in block $block" }
    } finally { Pop-Location }
  }
}
node (Join-Path $PSScriptRoot 'pathofbydlo-summary.mjs') $out vendor-eager
if ($LASTEXITCODE) { throw 'Invalid engine comparison' }
node (Join-Path $PSScriptRoot 'pathofbydlo-summary.mjs') $out current-eager summary-assets.json
if ($LASTEXITCODE) { throw 'Invalid asset comparison' }

$env:WAVE_D_BLOCK_OFFSET = '0'
$video = Join-Path (Split-Path -Parent $out) 'video'
$captureTools = Join-Path (Split-Path -Parent $out) 'capture-tools'
if (Test-Path -LiteralPath (Join-Path $captureTools 'ffmpeg-1011/INSTALLATION_COMPLETE')) {
  $env:PLAYWRIGHT_BROWSERS_PATH = $captureTools
}
node (Join-Path $PSScriptRoot 'pathofbydlo-prepare.mjs') $GameBefore
if ($LASTEXITCODE) { throw 'Cannot prepare original gameplay video' }
foreach ($arm in @(
    @{ Label = 'before-6876190'; Game = $GameBefore; Assets = 'eager' },
    @{ Label = 'after-02578eb'; Game = $GameVendor; Assets = 'eager' },
    @{ Label = 'wave-d-voxkera-020'; Game = $GameCurrent; Assets = 'eager' },
    @{ Label = 'wave-d-visible-assets'; Game = $GameCurrent; Assets = 'visible' }
  )) {
  Push-Location -LiteralPath $arm.Game
  try {
    node --import tsx scripts/wave-d-run.mjs "--output=$video" "--label=$($arm.Label)" "--assets=$($arm.Assets)" --seconds=14 --video
    if ($LASTEXITCODE) {
      node --import tsx scripts/wave-d-run.mjs "--output=$video" "--label=$($arm.Label)" "--assets=$($arm.Assets)" --seconds=14 --video --canvas-video
      if ($LASTEXITCODE) { throw "Gameplay video failed for $($arm.Label)" }
    }
  } finally { Pop-Location }
}
