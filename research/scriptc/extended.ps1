$ErrorActionPreference='Stop'
Set-Location $PSScriptRoot
function Invoke-Checked([string]$program, [string[]]$arguments) {
  & $program @arguments
  if ($LASTEXITCODE) {throw "$program failed with $LASTEXITCODE"}
}
Invoke-Checked node @('generate.mjs')
Invoke-Checked node @('isolate.mjs')
Invoke-Checked node @('spectrum.mjs')
$compiler='node_modules/scriptc/launcher.mjs'
$oldTarget=$env:SCRIPTC_TARGET
try {
  $env:SCRIPTC_TARGET='wasm32-wasi'
  Invoke-Checked node @($compiler,'build','dist/bench.ts','--optimization','speed','--node-islands','off','-o','dist/bench.wasm')
  $env:SCRIPTC_TARGET=$null
  foreach ($file in 'pipe','dist/m1','dist/m2','dist/spectrum') {
    Invoke-Checked node @($compiler,'build',"$file.ts",'--optimization','speed','--node-islands','off','-o',"dist/$(Split-Path $file -Leaf).exe")
  }
} finally { $env:SCRIPTC_TARGET=$oldTarget }
Invoke-Checked node @('check-spectrum.mjs')
Invoke-Checked python @('pmu.py')
Invoke-Checked python @('windows.py')
Invoke-Checked node @('browser.mjs')
foreach ($mode in 'js','native','native','js') {
  Invoke-Checked node @('lab.mjs',"--$mode")
  if ($mode -eq 'native') {
    foreach ($port in 27102,27103) {
      if (!(Select-String -Quiet -SimpleMatch "native spectrum OK $port" dist/lab.log)) { throw "No native signal from $port" }
    }
  }
}
Invoke-Checked node @('compare.mjs')
Push-Location ../..
try {
  Invoke-Checked npm.cmd @('run','build')
  foreach ($scenario in 'relay','terrain') {
    $out="research/scriptc/dist/$scenario"
    $options=@('scripts/benchmark-relay.mjs','--channel','msedge','--blocks','3','--output',$out)
    if ($scenario -eq 'terrain') { $options+=@('--terrain','--diagnostics') }
    Invoke-Checked node $options
    $latest=Get-ChildItem $out -Directory | Sort-Object LastWriteTime -Descending | Select-Object -First 1
    Copy-Item (Join-Path $latest.FullName 'summary.json') "research/scriptc/$scenario.json"
  }
} finally { Pop-Location }
