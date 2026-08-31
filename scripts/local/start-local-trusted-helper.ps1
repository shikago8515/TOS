[CmdletBinding()]
param(
    [string]$RepoRoot = "",
    [string]$HelperRoot = "",
    [string]$SourceRoot = "",
    [string]$DataDir = "",
    [switch]$SkipIfMissing,
    [switch]$MigrateExistingBinding,
    [switch]$ValidateOnly
)

$ErrorActionPreference = "Stop"
Set-StrictMode -Version Latest

function Resolve-RepositoryRoot {
    param([string]$RequestedRoot)

    $candidate = if ([string]::IsNullOrWhiteSpace($RequestedRoot)) {
        Join-Path $PSScriptRoot "..\.."
    } else {
        $RequestedRoot
    }
    $resolved = [System.IO.Path]::GetFullPath($candidate).TrimEnd("\")
    if (-not (Test-Path -LiteralPath (Join-Path $resolved "tms-frontend\package.json") -PathType Leaf)) {
        throw "RepoRoot does not contain the TOS frontend."
    }
    return $resolved
}

function Resolve-HelperSourceRoot {
    param(
        [string]$RepositoryRoot,
        [string]$RequestedRoot
    )

    $candidate = if ([string]::IsNullOrWhiteSpace($RequestedRoot)) {
        Join-Path $RepositoryRoot "tms-electron-app"
    } else {
        $RequestedRoot
    }
    $resolved = [System.IO.Path]::GetFullPath($candidate).TrimEnd("\")
    $required = @(
        "automation-launcher\server.js",
        "automation-launcher\trusted-device-runtime.js",
        "automation-launcher\binding-log-boundaries.js",
        "automation-launcher\trusted-log-sources.js",
        "run-observer-helper\index.mjs",
        "trusted-device-identity.js"
    )
    foreach ($relativePath in $required) {
        if (-not (Test-Path -LiteralPath (Join-Path $resolved $relativePath) -PathType Leaf)) {
            throw "SourceRoot is missing required helper source: $relativePath"
        }
    }
    return $resolved
}

function Resolve-InstalledHelperRoot {
    param([string]$RequestedRoot)

    $candidates = New-Object System.Collections.Generic.List[string]
    if (-not [string]::IsNullOrWhiteSpace($RequestedRoot)) {
        $candidates.Add($RequestedRoot)
    }
    if (-not [string]::IsNullOrWhiteSpace($env:TOS_LOCAL_HELPER_INSTALL_ROOT)) {
        $candidates.Add($env:TOS_LOCAL_HELPER_INSTALL_ROOT)
    }
    try {
        $uninstall = Get-ItemProperty -LiteralPath "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\TOSAutomationHelper" -ErrorAction Stop
        if (-not [string]::IsNullOrWhiteSpace([string]$uninstall.InstallLocation)) {
            $candidates.Add([string]$uninstall.InstallLocation)
        }
    } catch {
        # The helper can also be a portable development installation.
    }
    if (-not [string]::IsNullOrWhiteSpace($env:LOCALAPPDATA)) {
        $candidates.Add((Join-Path $env:LOCALAPPDATA "TOS-Automation-Helper"))
    }
    $candidates.Add("D:\TOS\TOS-Automation-Helper")

    foreach ($candidate in $candidates) {
        if ([string]::IsNullOrWhiteSpace($candidate)) { continue }
        $resolved = [System.IO.Path]::GetFullPath($candidate).TrimEnd("\")
        if ((Test-Path -LiteralPath (Join-Path $resolved "node\node.exe") -PathType Leaf) -and
            (Test-Path -LiteralPath (Join-Path $resolved "automation-apps\registry.json") -PathType Leaf) -and
            (Test-Path -LiteralPath (Join-Path $resolved "TOS-Automation-Helper-Dpapi.exe") -PathType Leaf) -and
            (Test-Path -LiteralPath (Join-Path $resolved "automation-helper-version.json") -PathType Leaf)) {
            return $resolved
        }
    }
    return ""
}

function Stop-ExpectedHelperListener {
    param(
        [string]$ExpectedNodePath,
        [int]$Port = 3210
    )

    $listeners = @(Get-NetTCPConnection -LocalAddress "127.0.0.1" -LocalPort $Port -State Listen -ErrorAction SilentlyContinue)
    if ($listeners.Count -eq 0) { return }
    $ownerIds = @($listeners | Select-Object -ExpandProperty OwningProcess -Unique)
    if ($ownerIds.Count -ne 1) {
        throw "Local helper port $Port has multiple owners; refusing to stop them."
    }
    $owner = Get-Process -Id $ownerIds[0] -ErrorAction Stop
    $ownerPath = [System.IO.Path]::GetFullPath([string]$owner.Path)
    if (-not $ownerPath.Equals($ExpectedNodePath, [System.StringComparison]::OrdinalIgnoreCase)) {
        throw "Local helper port $Port is owned by an unrelated process: $ownerPath"
    }
    Stop-Process -Id $owner.Id -Force
    $deadline = (Get-Date).AddSeconds(10)
    do {
        Start-Sleep -Milliseconds 250
        $remaining = @(Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue)
    } while ($remaining.Count -gt 0 -and (Get-Date) -lt $deadline)
    if ($remaining.Count -gt 0) {
        throw "The previous local helper did not release port $Port."
    }
}

function Copy-ExistingBindingForLocalDevelopment {
    param([string]$TargetDataDir)

    if ([string]::IsNullOrWhiteSpace($env:APPDATA)) { return }
    $relativeIdentityPath = "run-observer\trusted-device\device-identity.json"
    $target = Join-Path $TargetDataDir $relativeIdentityPath
    if (Test-Path -LiteralPath $target -PathType Leaf) { return }
    $source = Join-Path (Join-Path $env:APPDATA "TOS-Automation-Helper") $relativeIdentityPath
    if (-not (Test-Path -LiteralPath $source -PathType Leaf)) { return }
    $targetParent = Split-Path -Parent $target
    [System.IO.Directory]::CreateDirectory($targetParent) | Out-Null
    [System.IO.File]::Copy($source, $target, $false)
}

$root = Resolve-RepositoryRoot -RequestedRoot $RepoRoot
$sourceRoot = Resolve-HelperSourceRoot -RepositoryRoot $root -RequestedRoot $SourceRoot
$installedRoot = Resolve-InstalledHelperRoot -RequestedRoot $HelperRoot
if ([string]::IsNullOrWhiteSpace($installedRoot)) {
    if ($SkipIfMissing) {
        Write-Warning "TOS Automation Helper is not installed; the local web stack will continue without trusted-device log evidence."
        exit 0
    }
    throw "TOS Automation Helper installation was not found."
}

$nodePath = [System.IO.Path]::GetFullPath((Join-Path $installedRoot "node\node.exe"))
$serverPath = [System.IO.Path]::GetFullPath((Join-Path $sourceRoot "automation-launcher\server.js"))
$localDataDir = if ([string]::IsNullOrWhiteSpace($DataDir)) {
    Join-Path $root ".tos-local\data\trusted-helper"
} else {
    [System.IO.Path]::GetFullPath($DataDir)
}
if ([System.IO.Path]::GetFullPath($localDataDir) -eq [System.IO.Path]::GetPathRoot($localDataDir)) {
    throw "Local helper data directory cannot be a filesystem root."
}

if ($MigrateExistingBinding) {
    Copy-ExistingBindingForLocalDevelopment -TargetDataDir $localDataDir
}

if ($ValidateOnly) {
    Write-Output "Local trusted helper configuration is valid."
    exit 0
}

Stop-ExpectedHelperListener -ExpectedNodePath $nodePath

$runtimeDir = Join-Path $root ".tos-local\runtime"
[System.IO.Directory]::CreateDirectory($runtimeDir) | Out-Null
[System.IO.Directory]::CreateDirectory($localDataDir) | Out-Null
$stdoutPath = Join-Path $runtimeDir "trusted-helper.stdout.log"
$stderrPath = Join-Path $runtimeDir "trusted-helper.stderr.log"

# The installed helper defaults to production endpoints. Local development must
# use a separate identity directory and explicit loopback endpoints so a local
# binding can never be invalidated by a production 403 response.
$env:TMS_AUTOMATION_APP_ROOT = Join-Path $installedRoot "automation-apps"
$env:TMS_AUTOMATION_LAUNCHER_DATA_DIR = $localDataDir
$env:TMS_AUTOMATION_APP_NAME = "TOS-Automation-Helper-Local"
$env:TOS_IDENTITY_API_URL = "http://127.0.0.1:8080"
$env:TOS_REMOTE_BACKEND_URL = "http://127.0.0.1:8000"
$env:TOS_WEB_APP_URL = "http://127.0.0.1:5174/"
$env:TOS_AUTOMATION_MODULE_UPDATES = "0"
$env:TOS_AUTOMATION_MODULE_STARTUP_SYNC = "0"
# 本地绑定状态仍隔离在 .tos-local；日志证据只读取安装版小助手固定的
# %APPDATA% 日志目录。
$env:TOS_LOCAL_READ_INSTALLED_HELPER_LOGS = "1"
$env:TOS_AUTOMATION_HELPER_DPAPI_BRIDGE = Join-Path $installedRoot "TOS-Automation-Helper-Dpapi.exe"
$env:TOS_AUTOMATION_HELPER_VERSION_FILE = Join-Path $installedRoot "automation-helper-version.json"

$helper = Start-Process -FilePath $nodePath `
    -ArgumentList @($serverPath, "--tos-local-read-installed-helper-logs") `
    -WorkingDirectory $sourceRoot -WindowStyle Hidden `
    -RedirectStandardOutput $stdoutPath -RedirectStandardError $stderrPath -PassThru

$deadline = (Get-Date).AddSeconds(30)
$status = $null
do {
    try {
        $status = Invoke-RestMethod -Method Get -Uri "http://127.0.0.1:3210/api/trusted-device/status" `
            -Headers @{ Origin = "http://127.0.0.1:5174" } -TimeoutSec 2
    } catch {
        $status = $null
    }
    if ($null -eq $status) { Start-Sleep -Milliseconds 500 }
} while ($null -eq $status -and (Get-Date) -lt $deadline)

if ($null -eq $status) {
    Stop-Process -Id $helper.Id -Force -ErrorAction SilentlyContinue
    throw "Local trusted helper did not become ready. See $stderrPath."
}

$pidRecord = [ordered]@{
    pid = $helper.Id
    startedAt = (Get-Date).ToUniversalTime().ToString("o")
    executablePath = $nodePath
    sourceRoot = $sourceRoot
    installedRoot = $installedRoot
    dataDir = [System.IO.Path]::GetFullPath($localDataDir)
}
[System.IO.File]::WriteAllText(
    (Join-Path $runtimeDir "trusted-helper.pid.json"),
    ($pidRecord | ConvertTo-Json -Depth 2),
    (New-Object System.Text.UTF8Encoding($false))
)

Write-Output "Local trusted helper is ready on http://127.0.0.1:3210 (state=$($status.state), bound=$($status.bound), evidenceConnected=$($status.evidenceConnected))."
