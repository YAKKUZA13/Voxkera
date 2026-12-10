param(
  [Parameter(Mandatory = $true)][string]$GameWorktree,
  [Parameter(Mandatory = $true)][string]$Output,
  [int]$Blocks = 3,
  [int]$Seconds = 8
)

$ErrorActionPreference = 'Stop'
$revisions = @('6876190', '0b02e17', '55c761e', 'b8ed4bc', 'fb5ab57', 'e0ba6b8', '3a6e04e', '02578eb')
$outputPath = [IO.Path]::GetFullPath($Output)
Push-Location -LiteralPath $GameWorktree
try {
  for ($block = 0; $block -lt $Blocks; $block++) {
    $env:WAVE_D_BLOCK_OFFSET = "$block"
    for ($position = 0; $position -lt $revisions.Count; $position++) {
      $index = ($position + $block * 3) % $revisions.Count
      $revision = $revisions[$index]
      git switch --quiet --detach $revision
      if ($LASTEXITCODE) { throw "Cannot prepare $revision" }
      try {
        node (Join-Path $PSScriptRoot 'pathofbydlo-prepare.mjs') .
        if ($LASTEXITCODE) { throw "Cannot stub measurement hook for $revision" }
        npm.cmd run build | Select-Object -Last 2
        if ($LASTEXITCODE) { throw "Cannot build $revision" }
        node --import tsx scripts/wave-d-run.mjs "--output=$outputPath" "--label=$revision" "--seconds=$Seconds"
        if ($LASTEXITCODE) { throw "Replay failed for $revision in block $block" }
      } finally {
        git restore --source=HEAD --worktree -- apps/web/src/views/Play.tsx apps/web/dist
        if ($LASTEXITCODE) { throw "Cannot restore temporary measurement hook for $revision" }
      }
    }
  }
} finally {
  Pop-Location
}
