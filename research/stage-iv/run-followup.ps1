param(
  [Parameter(Mandatory)]
  [ValidateSet('R11Attribution', 'R11Allocation', 'R11Clean', 'R11Guards', 'R11Retained', 'R11Target120')]
  [string]$Run,
  [string]$Game = (Join-Path $PSScriptRoot '../../../stage-iv-r11'),
  [string]$Archive = (Join-Path $PSScriptRoot '../../../stage-iv-game-control/apps/web/dist-scalability'),
  [string]$Raw = (Join-Path $PSScriptRoot 'raw'),
  [string]$Channel = 'msedge',
  [int]$Blocks = 3
)

$ErrorActionPreference = 'Stop'
$Archive = (Resolve-Path -LiteralPath $Archive).Path
$Raw = (New-Item -ItemType Directory -Force -Path $Raw).FullName
$s3 = 'enemies=1000,props=10000,resolution=1440,animation=partial,visible=25,terrain=mass,durability=stress'
$s1 = 'enemies=100,props=1000,resolution=720,animation=full,visible=100,terrain=static,durability=stress'
$combined = 'bounds=affine,snapshotTransport=transfer'
$candidate = "$combined,animationPose=borrowed,shaderDefines=reuse,snapshotDecode=share-unchanged"
$common = @("--channel=$Channel", '--input-probes=0')
$triad = @('--stage-iv=experiment', "--stage-iii-dist=$Archive")
$paced = @('60', '120', 'uncapped')
$audit = @("--control-flags=$combined,stageIvAudit=on", "--candidate-flags=$candidate,stageIvAudit=on")
$sampling = @('--source-maps', '--allocations', '--profile-window=8')

Push-Location -LiteralPath $Game
try {
  switch ($Run) {
    'R11Attribution' {
      $attribution = @('--stage-iv=single', "--candidate-flags=$combined,stageIvAudit=on", '--source-maps', '--allocations',
        '--cpu-profile', "--case=$s3,seconds=30,presentationFps=uncapped", "--output=$Raw/r11-combined-attribution.json")
      & node scripts/benchmark-scalability.mjs @common @attribution
    }
    'R11Allocation' {
      $scenarios = @($paced | ForEach-Object { "--case=$s3,seconds=10,stageIvAudit=on,presentationFps=$_" })
      & node scripts/benchmark-scalability.mjs @common @triad @audit @sampling "--blocks=$Blocks" @scenarios "--output=$Raw/r11-allocation.json"
    }
    'R11Clean' {
      $scenarios = @($paced | ForEach-Object { "--case=$s3,seconds=10,presentationFps=$_" })
      & node scripts/benchmark-scalability.mjs @common @triad "--control-flags=$combined" "--candidate-flags=$candidate" "--blocks=$Blocks" @scenarios "--output=$Raw/r11-clean.json"
    }
    'R11Guards' {
      $guard = @("--channel=$Channel", '--stage-iv=experiment', "--control-flags=$combined", "--candidate-flags=$candidate",
        '--fixed-input-ticks', '--input-probes=30', "--case=$s3,seconds=10,presentationFps=uncapped", "--blocks=$Blocks",
        "--output=$Raw/r11-guards.json")
      & node scripts/benchmark-scalability.mjs @guard
    }
    'R11Retained' {
      $retained = @('--stage-iv=experiment', "--control-flags=$combined", "--candidate-flags=$candidate", '--heap-probe=5',
        "--case=$s3,seconds=30,presentationFps=uncapped", "--blocks=$Blocks", "--output=$Raw/r11-retention.json")
      & node scripts/benchmark-scalability.mjs @common @retained
    }
    'R11Target120' {
      & node scripts/benchmark-scalability.mjs @common @triad @audit @sampling "--case=$s1,seconds=10,stageIvAudit=on,presentationFps=120" "--blocks=$Blocks" "--output=$Raw/r11-target-120.json"
    }
  }
  if ($LASTEXITCODE -ne 0) { throw "Stage IV follow-up runner exited $LASTEXITCODE" }
} finally {
  Pop-Location
}
