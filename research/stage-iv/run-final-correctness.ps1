param(
  [Parameter(Mandatory)]
  [ValidateSet('Headless', 'H23Browser', 'H27', 'ReplayBrowser', 'Browser', 'All')]
  [string]$Phase,
  [string]$Game = (Join-Path $PSScriptRoot '../../../stage-iv-followup'),
  [string]$Output = (Join-Path $PSScriptRoot 'final/correctness'),
  [string]$Channel = 'msedge',
  [int]$H27Blocks = 1,
  [switch]$SkipEngineBuild,
  [switch]$SkipExampleBuild,
  [switch]$ReuseCombatDigest
)

$ErrorActionPreference = 'Stop'
if ($H27Blocks -lt 1) { throw 'H27 needs at least one full block' }
$Engine = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../..')).Path
$Game = (Resolve-Path -LiteralPath $Game).Path
$Output = (New-Item -ItemType Directory -Force -Path $Output).FullName
$logs = (New-Item -ItemType Directory -Force -Path (Join-Path $Output 'logs')).FullName
$encoding = [Text.UTF8Encoding]::new($false)
$gameRef = 'a7b57e1'
$gameRuntimeRef = '7195283'
$engineRef = '95649d4'

function Invoke-Logged($Directory, $Program, [string[]]$Arguments, $LogName) {
  $logPath = Join-Path $logs "$LogName.log"
  Write-Host "[$LogName] $Program $($Arguments -join ' ')"
  Push-Location -LiteralPath $Directory
  $saved = $ErrorActionPreference
  $log = [IO.StreamWriter]::new($logPath, $false, $encoding)
  $log.AutoFlush = $true
  try {
    $ErrorActionPreference = 'Continue'
    $lines = @(& $Program @Arguments 2>&1 | ForEach-Object {
      $line = "$_"
      $log.WriteLine($line)
      $line
    })
    $code = $LASTEXITCODE
    if ($code -ne 0) { throw "$LogName exited $code. See $logPath" }
    return ($lines -join "`n")
  } finally {
    $log.Dispose()
    $ErrorActionPreference = $saved
    Pop-Location
  }
}

function Write-Json($Filename, $Value) {
  [IO.File]::WriteAllText((Join-Path $Output $Filename), (($Value | ConvertTo-Json -Depth 20) + "`n"), $encoding)
}

function Read-Json($Filename) {
  Get-Content -Encoding UTF8 -Raw -LiteralPath $Filename | ConvertFrom-Json
}

function Assert-Unchanged($Directory, $Ref, [string[]]$Paths) {
  & git -C $Directory diff --quiet $Ref -- @Paths
  if ($LASTEXITCODE -ne 0) { throw "Checked-out runtime or fixture differs from $Ref in $Directory" }
}

Assert-Unchanged $Game $gameRef @('apps','packages','tests','vendor','scripts','package.json','package-lock.json','vitest.config.ts')
Assert-Unchanged $Engine $engineRef @('packages','examples','research/h23','research/h27','research/v05','research/h32/results/scalar','scripts','package-lock.json')

$scalar = Join-Path $Engine 'research/h32/results/scalar'
$wasmHash = (Get-FileHash -LiteralPath (Join-Path $scalar 'v05_bg.wasm') -Algorithm SHA256).Hash.ToLowerInvariant()
$rustHash = (Get-FileHash -LiteralPath (Join-Path $Engine 'research/v05/rust/src/lib.rs') -Algorithm SHA256).Hash.ToLowerInvariant()
$scalarBuild = Read-Json (Join-Path $scalar 'build.json')
$historical = Read-Json (Join-Path $Engine 'research/h23/results/local-2026-12-06/meshing-four-way-extended-summary.json')
if ($wasmHash -cne $scalarBuild.wasmSha256 -or $rustHash -cne $scalarBuild.rustSourceSha256 -or
    $wasmHash -cne $historical.metrics.'v05-wasm-scalar'.wasmSha256) {
  throw 'Pinned H23 scalar artifact does not match the accepted H23 binary and source'
}

$rustTools = [ordered]@{}
foreach ($tool in @('rustc','cargo','wasm-pack')) {
  $command = Get-Command $tool -ErrorAction SilentlyContinue
  $rustTools[$tool] = if ($command) { $command.Source } else { $null }
}
$gameVendor = (Read-Json (Join-Path $Game 'vendor/voxkera/manifest.json')).packages |
  Select-Object name, version, filename, sha256
$provenance = [ordered]@{
  phase = $Phase
  recordedUtc = [DateTime]::UtcNow.ToString('o')
  node = (& node --version)
  gameRevision = (& git -C $Game rev-parse HEAD)
  gameRuntime = (& git -C $Game rev-parse $gameRuntimeRef)
  engineRevision = (& git -C $Engine rev-parse HEAD)
  engineRuntime = (& git -C $Engine rev-parse $engineRef)
  gameVendor = @($gameVendor)
  scalarWasmSha256 = $wasmHash
  scalarWasmBuild = $scalarBuild
  optionalRustTools = $rustTools
  checkedWasm = 'Historical accepted V05 Wasm scalar'
  browserChannel = $Channel
}
Write-Json "provenance-$Phase.json" $provenance

function Run-Headless {
  if (!$SkipEngineBuild) {
    $null = Invoke-Logged $Engine 'npm.cmd' @('run','build:pkgs') 'build-engine'
  }
  $replay = if ($ReuseCombatDigest) { Get-Content -Encoding UTF8 -Raw -LiteralPath (Join-Path $logs 'combat-digest.log') }
    else { Invoke-Logged $Game 'node' @('--import','tsx','scripts/combat-trace-digest.ts','--same-combat-identity') 'combat-digest' }
  $oldReplay = Read-Json (Join-Path $PSScriptRoot 'raw/replay-control.json')
  $newReplay = $replay | ConvertFrom-Json
  Write-Json 'combat-replay-candidate.json' @($newReplay)
  Write-Json 'combat-replay-control.json' @($oldReplay)
  if ($newReplay.Count -ne 9 -or
      ($newReplay | ConvertTo-Json -Depth 10 -Compress) -cne ($oldReplay | ConvertTo-Json -Depth 10 -Compress)) {
    throw 'Authoritative replay digests differ from the Stage III reference'
  }
  Write-Json 'combat-replay-check.json' @{ result = 'PASS'; trials = $newReplay.Count; ticks = ($newReplay.steps | Measure-Object -Sum).Sum }
  $null = Invoke-Logged $Game 'node' @('node_modules/vitest/vitest.mjs','run','--configLoader','native','--pool','threads','--maxWorkers=1',
    'tests/integration/snapshot-transport.test.ts','tests/integration/simulation-worker-transport.test.ts',
    'packages/game-client/test/shader-defines-cache.test.ts') 'game-headless-contracts'
  $null = Invoke-Logged $Engine 'node' @('--import','tsx','tests/smoke-character-runtime.ts') 'engine-character-runtime'
  $null = Invoke-Logged $Engine 'node' @('--import','tsx','tests/smoke-packed-character-batch.ts') 'engine-packed-batch'
  $null = Invoke-Logged $Engine 'node' @('--import','tsx','research/h23/run.mjs','--extended','--seed','417',
    '--wasm', $scalar, '--output', (Join-Path $Output 'h23-meshing')) 'h23-meshing'
  $null = Invoke-Logged $Engine 'node' @('--import','tsx','research/h23/run-contracts.mjs','--extended','--seed','417',
    '--output', (Join-Path $Output 'h23-contracts')) 'h23-contracts'
}

function Build-Examples([bool]$AllExamples) {
  if ($SkipExampleBuild) { return }
  if (!$SkipEngineBuild -and $Phase -ne 'All') {
    $null = Invoke-Logged $Engine 'npm.cmd' @('run','build:pkgs') 'build-engine'
  }
  $null = Invoke-Logged $Engine 'npm.cmd' @('--workspace','@voxkera/example-character','run','build') 'build-character'
  if ($AllExamples) {
    $null = Invoke-Logged $Engine 'npm.cmd' @('--workspace','@voxkera/example-asset-game','run','build') 'build-asset-game'
    $null = Invoke-Logged $Engine 'npm.cmd' @('--workspace','@voxkera/example-terrain','run','build','--','--base=/terrain/') 'build-terrain'
  }
}

function Run-H23Browser {
  $generated = Join-Path $Engine 'artifacts/h23/browser'
  $existing = @(Get-ChildItem -LiteralPath $generated -Directory -ErrorAction SilentlyContinue | Select-Object -ExpandProperty FullName)
  $null = Invoke-Logged $Engine 'node' @('research/h23/run-browser.mjs','--extended','--seed','417','--require-webgpu',
    '--channel', $Channel, '--runtime-dist','examples/character/dist') 'h23-browser'
  $current = @(Get-ChildItem -LiteralPath $generated -Directory | Where-Object { $_.FullName -notin $existing })
  if ($current.Count -ne 1) { throw "Expected one new H23 browser evidence folder in $generated" }
  $destination = (New-Item -ItemType Directory -Force -Path (Join-Path $Output 'h23-browser')).FullName
  foreach ($name in @('summary.json','cases.ndjson')) {
    Copy-Item -LiteralPath (Join-Path $current[0].FullName $name) -Destination (Join-Path $destination $name)
  }
  $proof = Read-Json (Join-Path $destination 'summary.json')
  if ($proof.heightfield.passed -ne 1044 -or $proof.heightfield.failed -ne 0 -or
      $proof.heightfield.residentPassed -ne 3 -or $proof.heightfield.adapter.isFallbackAdapter -ne $false -or
      $proof.runtimeLifecycle.status -ne 'pass' -or $proof.runtimeLifecycle.checks.Count -ne 6) {
    throw 'H23 browser result does not cover the accepted hardware and lifecycle checks'
  }
}

function Run-H27 {
  $destination = Join-Path $Output 'h27'
  $existing = @(Get-ChildItem -LiteralPath $destination -Directory -ErrorAction SilentlyContinue | Select-Object -ExpandProperty FullName)
  $null = Invoke-Logged $Engine 'node' @('research/h27/run.mjs','--blocks', "$H27Blocks",'--channel', $Channel,'--output', $destination) 'h27-run'
  $current = @(Get-ChildItem -LiteralPath $destination -Directory | Where-Object { $_.FullName -notin $existing })
  if ($current.Count -ne 1) { throw "Expected one new H27 evidence folder in $destination" }
  $verification = Invoke-Logged $Engine 'node' @('research/h27/verify-replay.mjs', $current[0].FullName) 'h27-verify'
  $proof = $verification | ConvertFrom-Json
  Write-Json 'h27-replay-proof.json' $proof
  if ($proof.trials -ne $H27Blocks * 14 -or $proof.checked.Count -ne 14) {
    throw 'H27 replay does not cover every accepted fixture in every requested block'
  }
}

function Run-ReplayBrowser {
  # The existing replay launcher falls back to Google Chrome. Use the same installed Chromium channel as H23/H27.
  $launcher = @'
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
const { chromium } = createRequire(resolve('package.json'))('playwright');
const launch = chromium.launch.bind(chromium);
chromium.launch = (options) => launch({ ...options, channel: process.env.VOXKERA_FINAL_REPLAY_CHANNEL });
'@
  $loader = 'data:text/javascript;base64,' + [Convert]::ToBase64String($encoding.GetBytes($launcher))
  $previousChannel = $env:VOXKERA_FINAL_REPLAY_CHANNEL
  try {
    $env:VOXKERA_FINAL_REPLAY_CHANNEL = $Channel
    $null = Invoke-Logged $Game 'node' @('--import','tsx','--import', $loader, 'scripts/verify-replay.ts') 'game-browser-replay'
  } finally { $env:VOXKERA_FINAL_REPLAY_CHANNEL = $previousChannel }
  $report = Join-Path $Game 'artifacts/acceptance/replay/report.json'
  $proof = Read-Json $report
  if (!$proof.ok -or $proof.scenarios.Count -ne 3 -or @($proof.scenarios | Where-Object { !$_.serverMatched }).Count) {
    throw 'The Node, Chromium and authoritative server replay result is incomplete'
  }
  Copy-Item -LiteralPath $report -Destination (Join-Path $Output 'combat-browser-replay.json')
}

if ($Phase -in @('Headless','All')) { Run-Headless }
if ($Phase -in @('H23Browser','H27','Browser','All')) { Build-Examples ($Phase -ne 'H23Browser') }
if ($Phase -in @('H23Browser','Browser','All')) { Run-H23Browser }
if ($Phase -in @('H27','Browser','All')) { Run-H27 }
if ($Phase -in @('ReplayBrowser','Browser','All')) { Run-ReplayBrowser }
Write-Host "Stage IV correctness evidence: $Output"
