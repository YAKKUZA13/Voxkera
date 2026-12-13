param(
  [Parameter(Mandatory)]
  [ValidateSet('Native', 'NativeRegression', 'Transport', 'Memory', 'MemoryConfirm', 'MatrixPages')]
  [string]$Run,
  [string]$Worktrees = (Join-Path $PSScriptRoot '../../..'),
  [string]$Channel = 'msedge'
)

$ErrorActionPreference = 'Stop'
$raw = Join-Path $PSScriptRoot 'raw'
New-Item -ItemType Directory -Force -Path $raw | Out-Null

function Invoke-Experiment($Folder, $Arguments) {
  Push-Location -LiteralPath (Join-Path $Worktrees $Folder)
  try {
    & node @Arguments
    if ($LASTEXITCODE -ne 0) { throw "Experiment exited $LASTEXITCODE in $Folder" }
  } finally { Pop-Location }
}

function Copy-Evidence($Folder, $RelativePath, $Name) {
  $source = Join-Path (Join-Path $Worktrees $Folder) $RelativePath
  Copy-Item -LiteralPath $source -Destination (Join-Path $raw $Name)
}

switch ($Run) {
  'Native' {
    $tree = 'stage-iv-native'
    Invoke-Experiment $tree @('research/stage-iv/check-native-pose.mjs')
    Copy-Evidence $tree 'research/stage-iv/raw/r4-pose.json' 'r4-pose.json'
    Invoke-Experiment $tree @('research/h32/check-greedy.mjs', '--stage-iv')
    Copy-Evidence $tree 'research/stage-iv/raw/r7-r8-terrain.json' 'r7-r8-terrain.json'
    Invoke-Experiment $tree @('research/h25/check-scene-renderer.mjs', '--stage-iv')
    Copy-Evidence $tree 'research/stage-iv/raw/r8-resident-lifecycle.json' 'r8-resident-lifecycle.json'
  }
  'NativeRegression' {
    $tree = 'stage-iv-native'
    Invoke-Experiment $tree @('research/h25/check-scene-renderer.mjs')
    Copy-Evidence $tree 'artifacts/stage-ii-native/renderer.json' 'h25-native-regression.json'
    Invoke-Experiment $tree @('research/h32/check-greedy.mjs')
    Copy-Evidence $tree 'artifacts/stage-ii-native/geometry.json' 'h32-native-regression.json'
  }
  'Transport' {
    $tree = 'stage-iv-transport-game'
    Invoke-Experiment $tree @('scripts/benchmark-snapshot-transport.mjs', '--blocks=3', '--frames=32', "--output=$raw/r2-s6.json")
    Invoke-Experiment $tree @('scripts/benchmark-scalability.mjs', "--channel=$Channel", '--blocks=3',
      '--snapshot-transport=clone', '--snapshot-transport=transfer', '--snapshot-transport=shared',
      '--case=enemies=300,props=1000,resolution=720,animation=full,seconds=10',
      '--case=enemies=1000,props=10000,resolution=1440,animation=partial,visible=25,terrain=mass,seconds=10',
      "--output=$raw/r2-s2-s3.json")
  }
  'Memory' {
    $tree = 'stage-iv-memory'
    $loader = './research/stage-iv/memory/source-loader.mjs'
    $bench = 'research/stage-iv/memory/run.mjs'
    Invoke-Experiment $tree @('--import', $loader, $bench, 'staging', '--blocks', '3', '--iterations', '9')
    Invoke-Experiment $tree @('--expose-gc', '--import', $loader, $bench, 'staging-profile', '--iterations', '18')
    Invoke-Experiment $tree @('--import', $loader, 'scripts/benchmark-voxel-storage.mjs', '--stage-iv',
      '--game-source', '../../stage-ii/game-stage-iii/apps/web/src/scalability.ts')
    Invoke-Experiment $tree @('--import', $loader, $bench, 'residency', '--game-root', '../../stage-ii/game-stage-iii', '--blocks', '3')
    Invoke-Experiment $tree @('research/stage-iv/memory/summarize.mjs')
    foreach ($file in @('staging.json', 'staging-profile.json', 'r9-trials.json', 'residency.json', 'memory-paired-summary.json')) {
      Copy-Evidence $tree "artifacts/stage-iv/$file" $file
    }
  }
  'MemoryConfirm' {
    $tree = 'stage-iv-memory'
    $output = 'artifacts/stage-iv/confirmation'
    Invoke-Experiment $tree @('--import', './research/stage-iv/memory/source-loader.mjs', 'research/stage-iv/memory/run.mjs',
      'staging', '--blocks', '7', '--iterations', '27', '--output', $output)
    Copy-Evidence $tree "$output/staging.json" 'staging-confirmed.json'
  }
  'MatrixPages' {
    $tree = 'stage-iv-transport-engine'
    Invoke-Experiment $tree @('scripts/benchmark-packed-matrix-upload.mjs', '--blocks=3', '--frames=12', '--count=1000',
      "--output=$raw/r6-null-engine.json")
    Invoke-Experiment "$tree/examples/character" @('../../node_modules/vite/bin/vite.js', 'build')
    Invoke-Experiment $tree @('scripts/benchmark-character-instances.mjs', '--dirty-pages', '--blocks=3',
      "--channel=$Channel", "--output=$raw/r6-owl")
  }
}
