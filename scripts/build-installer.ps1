# Package the same Windows binaries as the portable release.
[CmdletBinding()]
param(
    [string]$MakeNSIS,
    [string]$WebView2Setup
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$dist = Join-Path $root 'dist'
$payload = Join-Path $dist 'installer-input'
$version = (Get-Content -LiteralPath (Join-Path $root 'package.json') -Raw | ConvertFrom-Json).version
if ($version -notmatch '^\d+\.\d+\.\d+$') { throw 'Expected a numeric release version.' }

if (!$MakeNSIS) {
    $MakeNSIS = (Get-Command makensis.exe -ErrorAction SilentlyContinue).Source
    if (!$MakeNSIS) { $MakeNSIS = Join-Path ${env:ProgramFiles(x86)} 'NSIS\makensis.exe' }
}
if (!(Test-Path -LiteralPath $MakeNSIS -PathType Leaf)) {
    throw 'Install NSIS 3 or pass -MakeNSIS with the path to makensis.exe.'
}

# Never include an arbitrary file from a working install or an old build.
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = [IO.Compression.ZipFile]::OpenRead((Join-Path $dist 'noteplus-windows-x64.zip'))
$flags = @("/DVERSION=$version")
try {
    $required = @('noteplus.exe', 'Inter-OFL.txt', 'Third-party notices.txt')
    $allowed = $required + 'WebView2Loader.dll'
    $names = @($zip.Entries | ForEach-Object { $_.FullName })
    foreach ($file in $required) {
        if ($file -cnotin $names) { throw "Missing $file from the portable build." }
    }
    [IO.Directory]::CreateDirectory($payload) | Out-Null
    foreach ($entry in $zip.Entries) {
        if ($entry.FullName -cnotin $allowed) { throw "Unexpected ZIP entry $($entry.FullName)" }
        [IO.Compression.ZipFileExtensions]::ExtractToFile($entry, (Join-Path $payload $entry.Name), $true)
    }
    if ('WebView2Loader.dll' -cin $names) { $flags += '/DWITH_LOADER' }
} finally {
    $zip.Dispose()
}

$bootstrapper = Join-Path $payload 'MicrosoftEdgeWebview2Setup.exe'
if ($WebView2Setup) {
    Copy-Item -LiteralPath $WebView2Setup -Destination $bootstrapper -Force
} else {
    Invoke-WebRequest -Uri 'https://go.microsoft.com/fwlink/p/?LinkId=2124703' -OutFile $bootstrapper
}
$signature = Get-AuthenticodeSignature -LiteralPath $bootstrapper
if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch '^CN=Microsoft Corporation,') {
    throw 'Could not verify the Microsoft WebView2 bootstrapper signature.'
}

& $MakeNSIS /V3 /WX @flags (Join-Path $PSScriptRoot 'setup.nsi')
if ($LASTEXITCODE -ne 0) { throw "NSIS failed with exit code $LASTEXITCODE." }
Get-FileHash -Algorithm SHA256 -LiteralPath (Join-Path $dist 'noteplus-setup.exe')
