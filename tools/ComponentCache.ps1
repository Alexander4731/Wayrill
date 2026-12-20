# The last staged payload is the cache. Keep only a small receipt outside it.
# Include names as well as bytes so additions, renames and deletions invalidate it.
function Get-ComponentDigest([string[]]$Paths, [string[]]$Context = @()) {
    $lines = [Collections.Generic.List[string]]::new()
    foreach ($path in $Paths) {
        $entry = Get-Item -LiteralPath $path -Force -ErrorAction Stop
        $files = if ($entry.PSIsContainer) {
            Get-ChildItem -LiteralPath $entry.FullName -Recurse -File -Force -ErrorAction Stop
        } else { $entry }
        foreach ($file in $files) {
            $hash = (Get-FileHash -LiteralPath $file.FullName -ErrorAction Stop).Hash
            $lines.Add("$hash $($file.FullName)")
        }
    }
    $lines.Sort([StringComparer]::Ordinal)
    $data = ConvertTo-Json -Compress -InputObject @($Context, $lines)
    [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([Text.Encoding]::UTF8.GetBytes($data)))
}

function Get-NativeBuildKey([string[]]$Inputs) {
    $root = Split-Path $PSScriptRoot -Parent
    $paths = @($Inputs + @('tools/ComponentCache.ps1','tools/Enter-BuildEnvironment.ps1','rust-toolchain.toml') |
        ForEach-Object { Join-Path $root $_ })
    foreach ($dir in @("$root/.cargo","$root/src-tauri/.cargo",$env:CARGO_HOME)) {
        if ($dir -and (Test-Path -LiteralPath $dir)) {
            $paths += @(Get-ChildItem -LiteralPath $dir -File -Filter 'config*' | ForEach-Object FullName)
        }
    }
    $envKeys = Get-ChildItem Env: | Where-Object Name -Match '^(RUST|CARGO_(PROFILE|BUILD|TARGET|ENCODED_RUSTFLAGS)|TAURI_|VCTools|WindowsSDK|INCLUDE$|LIB$|LINK$|CL$|SOURCE_DATE_EPOCH$)' | Sort-Object Name
    $context = @(& rustc -vV) + @(& cargo -V) + @($envKeys | ForEach-Object { "$($_.Name)=$($_.Value)" })
    Get-ComponentDigest ($paths + (Get-Command link.exe,rc.exe,cl.exe -ErrorAction Stop).Source) $context
}

function Get-DesktopBuildKey([ValidateSet('Aquifer','Pool')][string]$Component) {
    # Hash the actual Vite bundle, including shared UI, assets and baked-in
    # variables. Generated Tauri schemas and Cargo target files are not inputs.
    $inputs = @("tools/Build-$Component.ps1",'src-tauri/src')
    if ($Component -eq 'Aquifer') {
        $crate = 'aquifer/src-tauri'
        $inputs += @('aquifer/dist',"$crate/resources","$crate/icons","$crate/.cargo","$crate/Cargo.lock",'service/win_size.rs','service/dpapi.rs','service/file_move.rs',
            'tools/tauri.prebuilt.json','node_modules/@tauri-apps/cli/package.json')
    } else {
        $crate = 'src-tauri/pool'
        $inputs += @('dist','src-tauri/icons','src-tauri/Cargo.toml','src-tauri/Cargo.lock',
            'service/Cargo.toml','service/ipc','service/protocol','service/limits.json')
        $inputs += @(Get-ChildItem -LiteralPath service -Filter '*.rs' -File | ForEach-Object { "service/$($_.Name)" })
    }
    $inputs += @("$crate/src","$crate/build.rs","$crate/Cargo.toml","$crate/tauri.conf.json","$crate/capabilities")
    Get-NativeBuildKey $inputs
}

function Get-CoreBuildKey {
    $paths = @('tools/ComponentCache.ps1','tools/Build-XrayCores.ps1','tools/Build-Networking-Service.ps1',
        'service/dependencies.json','service/core-init','service/core-control','service/xray-patches','service/tun-core')
    $options = Get-ChildItem Env: | Where-Object { $_.Name -match '^GO' -and $_.Name -notin 'GOCACHE','GOMODCACHE','GOMAXPROCS' } | Sort-Object Name
    Get-ComponentDigest ($paths | ForEach-Object { Join-Path $PSScriptRoot "../$_" }) @($options | ForEach-Object { "$($_.Name)=$($_.Value)" })
}

function Test-CorePayload([string[]]$Cores, $Dependencies) {
    $pin = $Dependencies.xray
    $tun = Get-Content -LiteralPath (Join-Path $PSScriptRoot '../service/daemon/src/tun-core-manifest.json') -Raw | ConvertFrom-Json
    foreach ($dir in $Cores) {
        if ((Get-FileHash -LiteralPath (Join-Path $dir 'wintun.dll')).Hash -ne $Dependencies.wintun.dllSha256) { return $false }
    }
    return $tun.sourceCommit -eq $pin.sourceCommit -and $tun.goVersion -eq $pin.build.goVersion -and
        (Get-FileHash -LiteralPath (Join-Path $Cores[0] 'xray.exe')).Hash -eq $pin.executableSha256 -and
        (Get-FileHash -LiteralPath (Join-Path $Cores[1] 'wayrill-tun.exe')).Hash -eq $tun.sha256
}

function Test-ComponentReceipt([string]$Name, [string]$Key, [string[]]$Outputs) {
    if ($env:CI -or $env:WAYRILL_REBUILD -eq '1') { return $false }
    $path = Join-Path $PSScriptRoot "../.tools/component-cache/$Name.sha256"
    if (!(Test-Path -LiteralPath $path -PathType Leaf)) { return $false }
    try {
        $receipt = [IO.File]::ReadAllText($path)
        if (!$receipt.StartsWith("$Key ", [StringComparison]::Ordinal)) { return $false }
        return $receipt -ceq "$Key $(Get-ComponentDigest $Outputs)"
    } catch [System.Management.Automation.ItemNotFoundException], [System.IO.IOException] {
        return $false
    }
}

function Save-ComponentReceipt([string]$Name, [string]$Key, [string[]]$Outputs) {
    $dir = Join-Path $PSScriptRoot '../.tools/component-cache'
    [IO.Directory]::CreateDirectory($dir) | Out-Null
    $file = Join-Path $dir "$Name.sha256"
    $temp = "$file.$([guid]::NewGuid().ToString('N'))"
    [IO.File]::WriteAllText($temp, "$Key $(Get-ComponentDigest $Outputs)")
    [IO.File]::Move($temp, $file, $true)
}
