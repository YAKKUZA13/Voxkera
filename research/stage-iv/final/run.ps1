param(
  [Parameter(Mandatory)]
  [ValidateSet('Pairs', 'Metrics', 'Input', 'Soak')]
  [string]$Run,
  [string]$Game = (Join-Path $PSScriptRoot '../../../../stage-iv-followup'),
  [string]$Control = (Join-Path $PSScriptRoot '../../../../stage-iv-game-control/apps/web/dist-scalability'),
  [string]$InputControl = (Join-Path $PSScriptRoot '../../../../stage-iv-game-combined-control/apps/web/dist-scalability'),
  [string]$Output = $PSScriptRoot,
  [string]$Channel = 'msedge'
)

$ErrorActionPreference = 'Stop'
$out = (New-Item -ItemType Directory -Force -Path $Output).FullName
$candidate = 'bounds=affine,snapshotTransport=transfer,animationPose=borrowed,shaderDefines=reuse,snapshotDecode=share-unchanged,architectureGeometry=typed,pavingResidency=eager'
$gl = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../../../scripts/instance-gl-counters.mjs')).Path
$common = @("--channel=$Channel", '--stage-iv=single', "--candidate-flags=$candidate")
$s1 = 'enemies=100,props=1000,resolution=720,animation=full,visible=100,terrain=static'
$s2 = 'enemies=300,props=1000,resolution=720,animation=full,visible=100,terrain=static'
$s3 = 'enemies=1000,props=10000,resolution=1440,animation=partial,visible=25,terrain=mass'
if ($Run -eq 'Input') { $Control = $InputControl }
$controlDist = if ($Run -ne 'Soak') { (Resolve-Path -LiteralPath $Control).Path }

Push-Location -LiteralPath $Game
try {
  switch ($Run) {
    'Pairs' {
      $runArgs = @("--stage-iii-dist=$controlDist", '--blocks=7', '--input-probes=0',
        "--case=$s1,seconds=10", "--case=$s2,seconds=10", "--case=$s3,seconds=10", "--output=$out/s1-s3.json")
    }
    'Metrics' {
      $runArgs = @("--stage-iii-dist=$controlDist", '--blocks=3', '--input-probes=0', '--allocations', '--profile-window=8',
        "--gl-probe=$gl", "--case=$s3,seconds=10,stageIvAudit=on", "--output=$out/s3-metrics.json")
    }
    'Input' {
      $runArgs = @("--stage-iii-dist=$controlDist", '--fixed-input-ticks', '--input-probes=130',
        "--case=$s1,seconds=30,durability=stress", "--case=$s2,seconds=30,durability=stress",
        "--case=$s3,seconds=30,durability=stress", "--output=$out/input.json")
    }
    'Soak' {
      $runArgs = @("--case=$s3,seconds=1800,stageIvAudit=on", '--heap-probe=120', '--input-probes=0', '--reload-probe',
        '--reload-seconds=10', "--output=$out/soak.json")
    }
  }
  & node scripts/benchmark-scalability.mjs @common @runArgs
  if ($LASTEXITCODE -ne 0) { throw "Stage IV final runner exited $LASTEXITCODE" }
} finally {
  Pop-Location
}
