param(
    [ValidateSet('playwright', 'firefox', 'webview2')]
    [string[]]$Target = @('playwright', 'firefox')
)
$ErrorActionPreference = 'Stop'
$root = Join-Path $PSScriptRoot 'artifacts'
$curl = Join-Path $env:WINDIR 'System32/curl.exe'

function Get-Archive([string]$Url, [string]$Path, [string]$Sha256) {
    if (-not (Test-Path -LiteralPath $Path)) {
        & $curl -fLsS $Url -o $Path
        if ($LASTEXITCODE) { throw "Download failed for $Url" }
    }
    if ((Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash -ne $Sha256) { throw "Unexpected SHA256 for $Path" }
}

if ($Target -contains 'playwright') {
    $browsers = (New-Item -ItemType Directory -Force (Join-Path $root 'browser-builds')).FullName
    $cdn = 'https://cdn.playwright.dev/dbazure/download/playwright/builds'
    $builds = @(
        @{ Name = 'firefox'; Revision = '1495'; Sha256 = '5026D00290A232724BB79019D1310F608B636F80E18D5CB7C3941B2799187ED0' },
        @{ Name = 'webkit'; Revision = '2215'; Sha256 = 'E1E931C786AB091F7B273270E823135F31126158D6859202C9C36D23393C328D' },
        @{ Name = 'winldd'; Revision = '1007'; Sha256 = '0069F0D11D4AD6DF068A068C003D22FE7DBEC192A47BBA64B2E115E9C8CE41D8' }
    )
    foreach ($build in $builds) {
        $filename = "$($build.Name)-win64.zip"
        $archive = Join-Path $browsers $filename
        Get-Archive "$cdn/$($build.Name)/$($build.Revision)/$filename" $archive $build.Sha256
        Expand-Archive -LiteralPath $archive -DestinationPath (Join-Path $browsers "$($build.Name)-$($build.Revision)") -Force
    }
}

if ($Target -contains 'firefox') {
    $stock = (New-Item -ItemType Directory -Force (Join-Path $root 'firefox-stock')).FullName
    $setup = Join-Path $stock 'Firefox Setup 161.0.exe'
    $driverZip = Join-Path $stock 'geckodriver-v0.37.1-win64.zip'
    Get-Archive 'https://archive.mozilla.org/pub/firefox/releases/161.0/win64/en-US/Firefox%20Setup%20161.0.exe' `
        $setup '8368757B8E39FFE0441B2489E051D0D5FFC016C246ED5634495104DA0E66FA83'
    Get-Archive 'https://github.com/mozilla/geckodriver/releases/download/v0.37.1/geckodriver-v0.37.1-win64.zip' `
        $driverZip 'DFED9315ABE8D2FBC1B6161A2EE8002452E79CF05EE92FDC653A4E26BC35EDD8'
    & (Join-Path $env:WINDIR 'System32/tar.exe') -xf $setup -C $stock
    if ($LASTEXITCODE) { throw 'Firefox extraction failed' }
    Expand-Archive -LiteralPath $driverZip -DestinationPath $stock -Force
    foreach ($file in @($setup, (Join-Path $stock 'core/firefox.exe'), (Join-Path $stock 'geckodriver.exe'))) {
        $signature = Get-AuthenticodeSignature -LiteralPath $file
        if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notlike 'CN=Mozilla Corporation,*') {
            throw "Unexpected Mozilla signature for $file"
        }
    }
}

if ($Target -contains 'webview2') {
    $sdk = (New-Item -ItemType Directory -Force (Join-Path $root 'webview2-sdk')).FullName
    $sdkZip = Join-Path $sdk 'webview2.zip'
    Get-Archive 'https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/1.0.4370.26/microsoft.web.webview2.1.0.4370.26.nupkg' `
        $sdkZip '1C0DACAC84B70109B3FD42F90C53A0BA942ABC3A87590D7A4E0CCD86E4A06CF4'
    Expand-Archive -LiteralPath $sdkZip -DestinationPath $sdk -Force
}
