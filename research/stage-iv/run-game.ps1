param(
  [Parameter(Mandatory)]
  [ValidateSet('ControlSoak', 'ControlBuild', 'CombinedControlBuild', 'AuditScreen', 'AuditProfile', 'AuditAttribution', 'BoundsScreen', 'BoundsProfile', 'Confirm', 'ConfirmCombined', 'Latency', 'FixedBoundsLatency', 'FixedBoundsLatencyConfirm', 'TransferLatency', 'SharedLatency', 'JointLatency', 'JointAudit', 'CandidateSoak', 'BrowserSmoke')]
  [string]$Run,
  [string]$Control = (Join-Path $PSScriptRoot '../../../stage-iv-game-control'),
  [string]$Candidate = (Join-Path $PSScriptRoot '../../../stage-iv-game-candidate'),
  [string]$Combined = (Join-Path $PSScriptRoot '../../../stage-iv-game-combined'),
  [string]$CombinedControl = (Join-Path $PSScriptRoot '../../../stage-iv-game-combined-control'),
  [string]$CandidateFlags = 'bounds=affine',
  [string]$Channel = 'msedge'
)

$ErrorActionPreference = 'Stop'
$raw = Join-Path $PSScriptRoot 'raw'
New-Item -ItemType Directory -Force -Path $raw | Out-Null
$gl = (Resolve-Path (Join-Path $PSScriptRoot '../../scripts/instance-gl-counters.mjs')).Path
$controlDist = Join-Path (Resolve-Path $Control).Path 'apps/web/dist-scalability'
$small = 'enemies=100,props=1000,resolution=720,animation=full,visible=100,terrain=static'
$medium = 'enemies=300,props=1000,resolution=720,animation=full,visible=100,terrain=static'
$large = 'enemies=1000,props=10000,resolution=1440,animation=partial,visible=25,terrain=mass'
$cases = @("--case=$small,seconds=10", "--case=$medium,seconds=10", "--case=$large,seconds=10")

function Invoke-Scalability($Checkout, $Arguments) {
  Push-Location -LiteralPath $Checkout
  try {
    & node scripts/benchmark-scalability.mjs "--channel=$Channel" @Arguments
    if ($LASTEXITCODE -ne 0) { throw "Scalability runner exited $LASTEXITCODE" }
  } finally { Pop-Location }
}

switch ($Run) {
  'ControlSoak' { Invoke-Scalability $Control @("--case=$large,seconds=1800", "--output=$raw/s7-control.json") }
  'ControlBuild' { Invoke-Scalability $Control @('--stage-iv=single', '--build-only') }
  'CombinedControlBuild' { Invoke-Scalability $CombinedControl @('--stage-iv=single', '--build-only') }
  'AuditScreen' { Invoke-Scalability $Control (@('--stage-iv=audit', '--blocks=3', "--gl-probe=$gl", "--output=$raw/r1-overhead.json") + @($cases[0], $cases[2])) }
  'AuditProfile' {
    Invoke-Scalability $Control @('--stage-iv=single', "--case=$large,seconds=30,durability=stress,stageIvAudit=on",
      '--cpu-profile', '--allocations', '--heap-probe=5', '--reload-probe', "--gl-probe=$gl", "--output=$raw/r1-profile.json")
  }
  'AuditAttribution' {
    Invoke-Scalability $Control @('--stage-iv=single', $cases[2], '--cpu-profile', '--allocations',
      "--output=$raw/r1-attribution.json")
  }
  'BoundsScreen' { Invoke-Scalability $Candidate (@('--stage-iv=bounds', '--blocks=3', "--output=$raw/r5-screen.json") + $cases) }
  'BoundsProfile' {
    Invoke-Scalability $Candidate @('--stage-iv=bounds', '--blocks=3', '--bounds-profile', '--cpu-profile',
      $cases[2], "--output=$raw/r5-profile.json")
  }
  'Confirm' {
    Invoke-Scalability $Candidate (@('--stage-iv=matched', '--blocks=7', "--baseline-dist=$controlDist",
      "--candidate-flags=$CandidateFlags", "--output=$raw/game-s1-s3.json") + $cases)
  }
  'ConfirmCombined' {
    $dist = Join-Path (Resolve-Path $CombinedControl).Path 'apps/web/dist-scalability'
    Invoke-Scalability $Combined (@('--stage-iv=matched', '--blocks=7', "--baseline-dist=$dist",
      "--candidate-flags=$CandidateFlags", "--output=$raw/game-s1-s3.json") + $cases)
  }
  'Latency' {
    Invoke-Scalability $Candidate @('--stage-iv=matched', "--baseline-dist=$controlDist",
      "--case=$small,seconds=30,durability=stress,stageIvAudit=on", "--case=$medium,seconds=30,durability=stress,stageIvAudit=on",
      "--case=$large,seconds=30,durability=stress,stageIvAudit=on", "--candidate-flags=$CandidateFlags",
      '--input-probes=130', '--input-interval=200', "--output=$raw/game-input.json")
  }
  'FixedBoundsLatency' {
    Invoke-Scalability $Combined @('--stage-iv=experiment', '--fixed-input-ticks', '--input-probes=130',
      '--control-flags=bounds=corners,snapshotTransport=clone', '--candidate-flags=bounds=affine,snapshotTransport=clone',
      "--case=$small,seconds=30,durability=stress", "--case=$medium,seconds=30,durability=stress",
      "--case=$large,seconds=30,durability=stress", "--output=$raw/game-input-fixed.json")
  }
  'FixedBoundsLatencyConfirm' {
    Invoke-Scalability $Combined @('--stage-iv=experiment', '--fixed-input-ticks', '--input-probes=130',
      '--control-flags=bounds=corners,snapshotTransport=clone', '--candidate-flags=bounds=affine,snapshotTransport=clone',
      "--case=$medium,seconds=30,durability=stress", "--output=$raw/game-input-fixed-confirm.json")
  }
  'TransferLatency' {
    Invoke-Scalability $Combined @('--stage-iv=experiment', '--fixed-input-ticks', '--input-probes=130', '--blocks=2',
      '--control-flags=bounds=corners,snapshotTransport=clone', '--candidate-flags=bounds=corners,snapshotTransport=transfer',
      "--case=$large,seconds=30,durability=stress", "--output=$raw/r2-transfer-input-fixed.json")
  }
  'SharedLatency' {
    Invoke-Scalability $Combined @('--stage-iv=experiment', '--fixed-input-ticks', '--input-probes=130', '--blocks=2',
      '--control-flags=bounds=corners,snapshotTransport=clone', '--candidate-flags=bounds=corners,snapshotTransport=shared',
      "--case=$large,seconds=30,durability=stress", "--output=$raw/r2-shared-input-fixed.json")
  }
  'JointLatency' {
    Invoke-Scalability $Combined @('--stage-iv=experiment', '--fixed-input-ticks', '--input-probes=130',
      '--control-flags=bounds=corners,snapshotTransport=clone', "--candidate-flags=$CandidateFlags",
      "--case=$small,seconds=30,durability=stress", "--case=$medium,seconds=30,durability=stress",
      "--case=$medium,seconds=30,durability=stress", "--case=$large,seconds=30,durability=stress",
      "--output=$raw/game-input-joint.json")
  }
  'JointAudit' {
    Invoke-Scalability $Combined @('--stage-iv=experiment', '--blocks=3', '--allocations',
      '--control-flags=bounds=corners,snapshotTransport=clone', "--candidate-flags=$CandidateFlags",
      "--case=$large,seconds=10,stageIvAudit=on", "--gl-probe=$gl", "--output=$raw/game-s3-audit.json")
  }
  'CandidateSoak' {
    Invoke-Scalability $Candidate @('--stage-iv=single', "--case=$large,seconds=1800", "--candidate-flags=$CandidateFlags",
      "--output=$raw/s7-candidate.json")
  }
  'BrowserSmoke' {
    $previousChannel = $env:BROWSER_CHANNEL
    $build = Join-Path (Resolve-Path $Candidate).Path 'artifacts/stage-iv/s8-browser'
    Push-Location -LiteralPath $Candidate
    try {
      $env:BROWSER_CHANNEL = $Channel
      & node scripts/engine-browser-smoke.mjs --require-isolated --bounds=affine --output $build
      if ($LASTEXITCODE -ne 0) { throw "Browser smoke exited $LASTEXITCODE" }
      Copy-Item -LiteralPath (Join-Path $build 'browser-report.json') -Destination (Join-Path $raw 's8-browser.json')
      Copy-Item -LiteralPath (Join-Path $build 'actual-arpg-stress.png') -Destination (Join-Path $raw 's8-browser.png')
    } finally {
      $env:BROWSER_CHANNEL = $previousChannel
      Pop-Location
    }
  }
}
