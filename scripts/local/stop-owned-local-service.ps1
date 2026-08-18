param(
    [Parameter(Mandatory = $true)]
    [ValidateSet("backend", "smtp", "identity", "observer")]
    [string]$Service,
    [string]$RepoRoot = "",
    [int]$RollbackSupervisorPid = 0,
    [string]$RollbackSupervisorStartTimeUtc = ""
)

$ErrorActionPreference = "Stop"

function Resolve-Root {
    param([string]$RequestedRoot)
    $root = if ([string]::IsNullOrWhiteSpace($RequestedRoot)) {
        [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot "..\.."))
    } else {
        [System.IO.Path]::GetFullPath($RequestedRoot)
    }
    if (-not (Test-Path -LiteralPath (Join-Path $root "package.json") -PathType Leaf)) {
        throw "Repository root is invalid."
    }
    return $root.TrimEnd("\")
}

function Get-ListenerPid {
    param([int]$Port)
    $connections = @(Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue)
    if ($connections.Count -eq 0) {
        foreach ($line in @(& "$env:SystemRoot\System32\netstat.exe" -ano -p TCP 2>$null)) {
            if ($line -match "^\s*TCP\s+(\S+):$Port\s+\S+\s+LISTENING\s+(\d+)\s*$") {
                $connections += [PSCustomObject]@{
                    LocalAddress = $matches[1].Trim("[").Trim("]")
                    OwningProcess = [int]$matches[2]
                }
            }
        }
    }
    if ($connections.Count -eq 0) { return $null }
    $ids = @($connections | ForEach-Object { [int]$_.OwningProcess } | Sort-Object -Unique)
    if ($ids.Count -ne 1 -or @($connections | Where-Object { $_.LocalAddress -ne "127.0.0.1" }).Count -gt 0) {
        throw "Service port is not exclusively owned on 127.0.0.1."
    }
    return $ids[0]
}

function Get-OwnedSupervisorTree {
    param(
        [string]$Root,
        [string]$ServiceName,
        [int]$SupervisorPid,
        [string]$ExpectedStartTimeUtc = ""
    )

    $recordPath = Join-Path $Root ".tos-local\runtime\$ServiceName.supervisor.json"
    $hasRecord = Test-Path -LiteralPath $recordPath -PathType Leaf
    if ($hasRecord) {
        $record = [System.IO.File]::ReadAllText($recordPath, [System.Text.Encoding]::UTF8) | ConvertFrom-Json
        if ([string]$record.service -ne $ServiceName -or [int]$record.supervisorPid -ne $SupervisorPid) {
            throw "Owned supervisor record does not match the requested rollback."
        }
        if ([System.IO.Path]::GetFullPath([string]$record.repoRoot).TrimEnd("\") -ne $Root) {
            throw "Owned supervisor record belongs to a different repository."
        }
        $recordedStartText = [string]$record.processStartTimeUtc
    } else {
        if ([string]::IsNullOrWhiteSpace($ExpectedStartTimeUtc)) {
            throw "Owned supervisor record does not exist for $ServiceName."
        }
        # The launcher supplies this timestamp only for the narrow interval in
        # which a new supervisor started but its ownership record could not be written.
        $recordedStartText = $ExpectedStartTimeUtc
    }
    $supervisor = Get-Process -Id $SupervisorPid -ErrorAction SilentlyContinue
    if ($null -eq $supervisor) {
        return [PSCustomObject]@{ RecordPath = if ($hasRecord) { $recordPath } else { "" }; ProcessIds = @(); SupervisorMissing = $true }
    }
    if ($supervisor.ProcessName -ne "powershell") {
        throw "Owned supervisor process name no longer matches."
    }
    $recordedStart = [DateTime]::Parse($recordedStartText).ToUniversalTime()
    if ([Math]::Abs(($supervisor.StartTime.ToUniversalTime() - $recordedStart).TotalSeconds) -gt 2) {
        throw "Owned supervisor PID was reused; refusing rollback."
    }
    $processInfo = Get-CimInstance Win32_Process -Filter "ProcessId=$SupervisorPid" -ErrorAction Stop
    $commandLine = ([string]$processInfo.CommandLine).Replace("/", "\")
    $launcherPath = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot "start-local-services.ps1"))
    if (-not $commandLine.ToLowerInvariant().Contains($launcherPath.ToLowerInvariant()) -or
        $commandLine -notmatch "(?i)-InternalService\s+(?:`"?)$([regex]::Escape($ServiceName))(?:`"?)(?:\s|$)") {
        throw "Owned supervisor command line no longer matches this launcher and service."
    }

    $allProcesses = @(Get-CimInstance Win32_Process -ErrorAction SilentlyContinue)
    $pendingParents = @($SupervisorPid)
    $descendants = @()
    while ($pendingParents.Count -gt 0) {
        $parent = $pendingParents[0]
        $pendingParents = @($pendingParents | Select-Object -Skip 1)
        foreach ($child in @($allProcesses | Where-Object { [int]$_.ParentProcessId -eq $parent })) {
            $childId = [int]$child.ProcessId
            if ($childId -gt 0 -and $childId -notin $descendants) {
                $descendants += $childId
                $pendingParents += $childId
            }
        }
    }
    return [PSCustomObject]@{
        RecordPath = if ($hasRecord) { $recordPath } else { "" }
        # Parent first; the stop path reverses this list so descendants are
        # terminated deepest-first and the exact recorded supervisor is last.
        ProcessIds = @($SupervisorPid) + $descendants
        SupervisorMissing = $false
    }
}

function Stop-OwnedSupervisorTree {
    param(
        [string]$Root,
        [string]$ServiceName,
        [int]$SupervisorPid,
        [int]$ExpectedPort,
        [string]$ExpectedStartTimeUtc = ""
    )

    $tree = Get-OwnedSupervisorTree -Root $Root -ServiceName $ServiceName -SupervisorPid $SupervisorPid -ExpectedStartTimeUtc $ExpectedStartTimeUtc
    $listener = Get-ListenerPid -Port $ExpectedPort
    if ($tree.SupervisorMissing) {
        if ($null -ne $listener) {
            throw "Owned supervisor exited but its service port is still listening; refusing ambiguous rollback."
        }
    } elseif ($null -ne $listener -and [int]$listener -notin @($tree.ProcessIds)) {
        throw "Service port is owned by a process outside the recorded supervisor tree."
    }
    $processIds = @($tree.ProcessIds)
    [array]::Reverse($processIds)
    foreach ($ownedProcessId in $processIds) {
        Stop-Process -Id $ownedProcessId -Force -ErrorAction SilentlyContinue
    }
    $deadline = [DateTime]::UtcNow.AddSeconds(10)
    do {
        Start-Sleep -Milliseconds 100
        $remaining = @($tree.ProcessIds | Where-Object { $null -ne (Get-Process -Id $_ -ErrorAction SilentlyContinue) })
    } while ($remaining.Count -gt 0 -and [DateTime]::UtcNow -lt $deadline)
    if ($remaining.Count -gt 0 -or $null -ne (Get-ListenerPid -Port $ExpectedPort)) {
        throw "$ServiceName rollback did not release its owned process tree and listener."
    }
    if (-not [string]::IsNullOrWhiteSpace([string]$tree.RecordPath) -and (Test-Path -LiteralPath $tree.RecordPath -PathType Leaf)) {
        Remove-Item -LiteralPath $tree.RecordPath -Force
    }
    $serviceRecordPath = Join-Path $Root ".tos-local\runtime\$ServiceName.pid.json"
    if (Test-Path -LiteralPath $serviceRecordPath -PathType Leaf) {
        $serviceRecord = [System.IO.File]::ReadAllText($serviceRecordPath, [System.Text.Encoding]::UTF8) | ConvertFrom-Json
        if ([int]$serviceRecord.supervisorPid -eq $SupervisorPid -and [string]$serviceRecord.service -eq $ServiceName) {
            Remove-Item -LiteralPath $serviceRecordPath -Force
        }
    }
}

$root = Resolve-Root -RequestedRoot $RepoRoot
$expectedPort = switch ($Service) {
    "backend" { 8000 }
    "identity" { 8080 }
    "observer" { 8090 }
    default { 1025 }
}
if ($RollbackSupervisorPid -gt 0) {
    Stop-OwnedSupervisorTree -Root $root -ServiceName $Service -SupervisorPid $RollbackSupervisorPid -ExpectedPort $expectedPort -ExpectedStartTimeUtc $RollbackSupervisorStartTimeUtc
    Write-Output "Rolled back launcher-owned local $Service supervisor $RollbackSupervisorPid."
    exit 0
}
$recordPath = Join-Path $root ".tos-local\runtime\$Service.pid.json"
if (-not (Test-Path -LiteralPath $recordPath -PathType Leaf)) {
    throw "Owned PID record does not exist for $Service."
}
$record = [System.IO.File]::ReadAllText($recordPath, [System.Text.Encoding]::UTF8) | ConvertFrom-Json
if ([string]$record.service -ne $Service -or [int]$record.port -ne $expectedPort) {
    throw "Owned PID record does not match the requested service."
}
if ([System.IO.Path]::GetFullPath([string]$record.repoRoot).TrimEnd("\") -ne $root) {
    throw "Owned PID record belongs to a different repository."
}
$processId = [int]$record.pid
$process = Get-Process -Id $processId -ErrorAction Stop
$expectedName = switch ($Service) {
    "backend" { "python" }
    "identity" { "java" }
    "observer" { "python" }
    default { "node" }
}
if ($process.ProcessName -ne $expectedName) {
    throw "Owned PID process name no longer matches."
}
$recordedStart = [DateTime]::Parse([string]$record.processStartTimeUtc).ToUniversalTime()
if ([Math]::Abs(($process.StartTime.ToUniversalTime() - $recordedStart).TotalSeconds) -gt 2) {
    throw "Owned PID was reused; refusing to stop it."
}
if ($Service -eq "observer") {
    $processInfo = Get-CimInstance Win32_Process -Filter "ProcessId=$processId" -ErrorAction Stop
    $commandLine = [string]$processInfo.CommandLine
    if ([string]::IsNullOrWhiteSpace($commandLine) -or $commandLine -notmatch "(?i)-m\s+uvicorn\s+app\.main:app" -or $commandLine -notlike "*run-observer*") {
        throw "Owned PID command line no longer matches the local Run Observer."
    }
}
$listenerPid = Get-ListenerPid -Port $expectedPort
if ($null -eq $listenerPid -or [int]$listenerPid -ne $processId) {
    throw "Owned PID no longer owns the expected listener."
}

Stop-Process -Id $processId -ErrorAction Stop
$deadline = [DateTime]::UtcNow.AddSeconds(10)
do {
    Start-Sleep -Milliseconds 100
    $remaining = Get-Process -Id $processId -ErrorAction SilentlyContinue
} while ($null -ne $remaining -and [DateTime]::UtcNow -lt $deadline)
if ($null -ne $remaining) {
    throw "$Service did not stop within 10 seconds."
}
if ($null -ne (Get-ListenerPid -Port $expectedPort)) {
    throw "$Service listener is still present after the owned process stopped."
}
if ($record.PSObject.Properties["supervisorPid"] -and [int]$record.supervisorPid -gt 0 -and
    (Test-Path -LiteralPath (Join-Path $root ".tos-local\runtime\$Service.supervisor.json") -PathType Leaf)) {
    Stop-OwnedSupervisorTree -Root $root -ServiceName $Service -SupervisorPid ([int]$record.supervisorPid) -ExpectedPort $expectedPort
} elseif (Test-Path -LiteralPath $recordPath -PathType Leaf) {
    Remove-Item -LiteralPath $recordPath -Force
}
Write-Output "Stopped launcher-owned local $Service process $processId."
