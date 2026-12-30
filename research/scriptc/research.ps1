$ErrorActionPreference='Stop'
Set-Location $PSScriptRoot
function Invoke-StudyCommand([string]$program,[string[]]$arguments) {
  & $program @arguments
  if ($LASTEXITCODE) {throw "$program $arguments failed ($LASTEXITCODE)"}
}
function Invoke-StudyNode([string[]]$arguments) {
  Invoke-StudyCommand node $arguments
}
$oldTarget=$env:SCRIPTC_TARGET
$oldQueue=$env:QUEUE
$compiler='node_modules/scriptc/launcher.mjs'
function Build-StudyExe([string]$name,[string]$extension) {
  Invoke-StudyNode @($compiler,'build',"dist/$name.ts",'--optimization','speed','--node-islands','off','-o',"dist/$name.$extension")
}
try {
  $env:QUEUE='8'
  $env:SCRIPTC_TARGET=$null
  Invoke-StudyNode @('generate.mjs')
  Invoke-StudyNode @('isolate.mjs')
  Invoke-StudyNode @('spectrum.mjs')
  Build-StudyExe spectrum exe
  Invoke-StudyNode @('abi.mjs')
  Invoke-StudyNode @($compiler,'build','--lib','--profile','abi.json','-o','dist/rf.lib.a')
  Invoke-StudyCommand zig @('cc','-shared','-O2','host.c','dist/rf.lib.a','-liphlpapi','-lws2_32','-o','dist/rf.dll')
  Invoke-StudyNode @($compiler,'build','dist/m2.ts','--emit','llvm','--node-islands','off','-o','dist/fft-win.ll')
  $env:SCRIPTC_TARGET='wasm32-wasi'
  Invoke-StudyNode @($compiler,'build','--lib','--profile','abi.json','-o','dist/rf.wasm')
  Invoke-StudyNode @($compiler,'build','dist/m2.ts','--emit','llvm','--node-islands','off','-o','dist/fft-wasi.ll')
  $env:SCRIPTC_TARGET=$null
  Invoke-StudyCommand rustc @('-O','--emit=llvm-ir','control.rs','-o','dist/rust.ll')
  Invoke-StudyNode @('twiddle.mjs')
  foreach ($name in 'trig','table') {
    Invoke-StudyCommand rustc @('-O',"dist/$name.rs",'-o',"dist/$name-rust.exe")
    Build-StudyExe $name exe
    $env:SCRIPTC_TARGET='wasm32-wasi'
    Build-StudyExe $name wasm
    $env:SCRIPTC_TARGET=$null
  }
  foreach ($file in 'vectors.mjs','scope.mjs','wire.mjs') { Invoke-StudyNode @($file) }
  foreach ($file in 'twiddle.py','cores.py','transport.py') { Invoke-StudyCommand python @('-B',$file) }
  $session=[Guid]::NewGuid().ToString()
  foreach ($test in @('matrix','acceptance','live')) {
    $out="dist/$test-$session.ndjson"
    if ($test -eq 'matrix') { Invoke-StudyNode @('flow.mjs','matrix',$out) }
    elseif ($test -eq 'live') { Invoke-StudyNode @('live.mjs','soak',$out) }
    else { Invoke-StudyNode @('flow.mjs','soak',$out) }
    Copy-Item -LiteralPath $out -Destination "$test.ndjson"
  }
  Invoke-StudyNode @('study.mjs')
  Invoke-StudyNode @('publish.mjs')
} finally {
  $env:SCRIPTC_TARGET=$oldTarget
  $env:QUEUE=$oldQueue
}
