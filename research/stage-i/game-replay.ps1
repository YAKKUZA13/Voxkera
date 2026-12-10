param(
  [Parameter(Mandatory = $true)][string]$Game,
  [Parameter(Mandatory = $true)][string]$WaveD,
  [Parameter(Mandatory = $true)][string]$Output,
  [int]$Blocks = 7
)

$ErrorActionPreference = 'Stop'
$out = [IO.Path]::GetFullPath($Output)
$instruments = Join-Path (Resolve-Path $WaveD).Path 'research/h27'
Push-Location -LiteralPath $Game
try {
  $view = (Resolve-Path 'apps/web/src/views/Play.tsx').Path
  $original = [IO.File]::ReadAllBytes($view)
  try {
    node (Join-Path $instruments 'pathofbydlo-prepare.mjs') .
    if ($LASTEXITCODE) { throw 'Cannot prepare game replay' }
    npm.cmd --workspace @arpg/web run build -- --outDir dist-stage-i | Select-Object -Last 3
    if ($LASTEXITCODE) { throw 'Cannot build game replay' }
  } finally { [IO.File]::WriteAllBytes($view, $original) }
  $script = (Resolve-Path 'scripts/wave-d-run.mjs').Path
  $body = [IO.File]::ReadAllText($script)
  $anchor = "root: resolve('apps/web'),"
  if (!$body.Contains($anchor)) { throw 'Unexpected Wave D runner' }
  [IO.File]::WriteAllText($script, $body.Replace($anchor, "$anchor build: { outDir: 'dist-stage-i' },"))
  for ($block = 0; $block -lt $Blocks; $block++) {
    $env:WAVE_D_BLOCK_OFFSET = "$block"
    $arms = if ($block % 2 -eq 0) { @('eager', 'hybrid') } else { @('hybrid', 'eager') }
    foreach ($arm in $arms) {
      node --import tsx scripts/wave-d-run.mjs "--output=$out" "--label=$arm" "--assets=$arm" --seconds=8
      if ($LASTEXITCODE) { throw "Cannot replay $arm in block $block" }
    }
  }
  node (Join-Path $instruments 'pathofbydlo-summary.mjs') $out eager
  if ($LASTEXITCODE) { throw 'Cannot summarize game replay' }
} finally { Pop-Location }
