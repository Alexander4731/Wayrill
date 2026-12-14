param([switch]$SkipTests, [string]$OutputDirectory, [string]$CurlPath)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'Enter-BuildEnvironment.ps1')
. (Join-Path $PSScriptRoot 'ComponentCache.ps1')
if (-not $OutputDirectory) { $OutputDirectory = Join-Path $taskProject '.tools/installer-aquifer' }
$taskOutput = [IO.Path]::GetFullPath($OutputDirectory)
$taskAquifer = Join-Path $taskProject 'aquifer'
Push-Location $taskProject
try {
    & npm.cmd run aquifer:check
    if ($LASTEXITCODE) { throw 'Aquifer frontend checks failed.' }
    if (-not $SkipTests) {
        & npm.cmd run aquifer:test
        if ($LASTEXITCODE) { throw 'Aquifer frontend tests failed.' }
    }
    & (Join-Path $PSScriptRoot 'Check-Native.ps1') -Component aquifer -SkipTests:$SkipTests
    $taskPreviousFlags = $env:RUSTFLAGS
    try {
        $env:RUSTFLAGS = ($env:RUSTFLAGS + ' -C target-feature=+crt-static').Trim()
        & npm.cmd run aquifer:build
        if ($LASTEXITCODE) { throw 'Aquifer frontend build failed.' }
        $taskKey = Get-DesktopBuildKey Aquifer
        $taskStaged = Join-Path $taskOutput 'wayrill-aquifer.exe'
        if (Test-ComponentReceipt Aquifer $taskKey $taskStaged) {
            Write-Host 'Reusing verified Aquifer executable.'
            $taskBinary = $taskStaged
        } else {
            Push-Location $taskAquifer
            try { & npm.cmd run desktop:build -- --config ../tools/tauri.prebuilt.json --target x86_64-pc-windows-msvc --ci --no-bundle -- --locked }
            finally { Pop-Location }
            if ($LASTEXITCODE) { throw 'Aquifer desktop build failed.' }
            $taskBinary = Join-Path $env:CARGO_TARGET_DIR 'x86_64-pc-windows-msvc/release/wayrill-aquifer.exe'
        }
        if ($taskKey -ne (Get-DesktopBuildKey Aquifer)) { throw 'Aquifer inputs changed during the build. Retry.' }
    } finally { $env:RUSTFLAGS = $taskPreviousFlags }
    & (Join-Path $PSScriptRoot 'Package-Aquifer.ps1') -BinaryPath $taskBinary -OutputDirectory $taskOutput -CurlPath $CurlPath
    if (-not $SkipTests) { & (Join-Path $PSScriptRoot 'Test-AquiferPackaging.ps1') -Package $taskOutput }
    Save-ComponentReceipt Aquifer $taskKey $taskStaged
    Write-Host "Wayrill Aquifer standalone package: $taskOutput"
} finally { Pop-Location }
