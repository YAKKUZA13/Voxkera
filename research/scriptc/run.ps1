$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
node generate.mjs
if ($LASTEXITCODE) { throw 'generation failed' }
$compiler = 'node_modules/scriptc/launcher.mjs'
node $compiler build dist/bench.ts --optimization speed --node-islands off -o dist/bench.exe
if ($LASTEXITCODE) { throw 'scriptc failed' }
rustc -O control.rs -o dist/control.exe
if ($LASTEXITCODE) { throw 'rustc failed' }
$bun = "$pwd\node_modules\@oven\bun-windows-x64\bin\bun.exe"
$bins = @{'node'=(Get-Command node.exe).Source; 'bun'=$bun; 'scriptc'="$pwd\dist\bench.exe"; 'rust'="$pwd\dist\control.exe"}
$records = @()
foreach ($round in 0..3) {
  foreach ($index in 0..3) {
    $name = @('node','bun','scriptc','rust')[($index+$round)%4]
    $p = New-Object System.Diagnostics.Process
    $p.StartInfo.FileName = $bins[$name]
    $p.StartInfo.WorkingDirectory = "$pwd"
    if ($name -in 'node','bun') { $p.StartInfo.Arguments = 'dist/bench.ts' }
    $p.StartInfo.UseShellExecute = $false
    $p.StartInfo.RedirectStandardOutput = $true
    $p.StartInfo.CreateNoWindow = $true
    [void]$p.Start()
    $output = $p.StandardOutput.ReadToEndAsync()
    $peak = 0
    while (!$p.WaitForExit(5)) {
      $p.Refresh()
      if (!$p.HasExited) { $peak = [Math]::Max([long]$peak,$p.PeakWorkingSet64) }
    }
    if ($p.ExitCode) { throw "$name failed" }
    $records += [PSCustomObject]@{round=$round; name=$name; peak=$peak; values=[double[]]($output.Result.Trim() -split '\s+')}
    $p.Dispose()
  }
}
$records | ConvertTo-Json -Depth 4 -Compress | Set-Content -Encoding ascii measurements.json
node report.mjs
if ($LASTEXITCODE) { throw 'validation failed' }
