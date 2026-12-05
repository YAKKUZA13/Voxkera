param(
    [string]$Sdk = (Join-Path $PSScriptRoot 'artifacts/webview2-sdk')
)
$ErrorActionPreference = 'Stop'
$outputDir = (New-Item -ItemType Directory -Force (Join-Path $PSScriptRoot 'artifacts/webview2-host')).FullName
$framework = Join-Path $Sdk 'lib/net462'
$refs = @(
    (Join-Path $framework 'Microsoft.Web.WebView2.WinForms.dll'),
    (Join-Path $framework 'Microsoft.Web.WebView2.Core.dll')
)
$loader = Join-Path $Sdk 'runtimes/win-x64/native/WebView2Loader.dll'
Copy-Item -LiteralPath ($refs + $loader) -Destination $outputDir
$csc = Join-Path $env:WINDIR 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
$exe = Join-Path $outputDir 'WebViewHost.exe'
& $csc /nologo /target:exe /platform:x64 "/out:$exe" /r:System.Windows.Forms.dll /r:System.Drawing.dll "/r:$($refs[0])" "/r:$($refs[1])" (Join-Path $PSScriptRoot 'WebViewHost.cs')
if ($LASTEXITCODE) { exit $LASTEXITCODE }
$exe
