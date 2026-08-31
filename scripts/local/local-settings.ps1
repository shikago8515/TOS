Set-StrictMode -Version Latest

$script:TosProcessHistoryArchiveEnvironmentNames = @(
    "TOS_PROCESS_HISTORY_ARCHIVE_MODE",
    "TOS_PROCESS_HISTORY_ARCHIVE_URL",
    "TOS_PROCESS_HISTORY_ARCHIVE_WRITER_ID",
    "TOS_PROCESS_HISTORY_ARCHIVE_TOKEN",
    "TOS_PROCESS_HISTORY_DISABLE_LOCAL_ARCHIVE",
    "TOS_ALLOW_REMOTE_HISTORY_ARCHIVE"
)
$script:TosProcessHistoryArchiveIssueKey = "__TOS_PROCESS_HISTORY_ARCHIVE_CONFIG_ISSUE"

function Get-TosLocalProcessHistoryArchiveEnvironmentPath {
    [CmdletBinding()]
    param([Parameter(Mandatory = $true)][string]$RepoRoot)

    return Join-Path $RepoRoot ".tos-local\config\process-history-archive.env"
}

function Read-TosLocalProcessHistoryArchiveEnvironment {
    [CmdletBinding()]
    param([Parameter(Mandatory = $true)][string]$Path)

    try {
        $values = Read-TosLocalProcessHistoryArchiveEnvironmentStrict -Path $Path
        return $values
    } catch {
        return @{
            TOS_PROCESS_HISTORY_ARCHIVE_MODE = "remote"
            __TOS_PROCESS_HISTORY_ARCHIVE_CONFIG_ISSUE = "private_config_invalid"
        }
    }
}

function Read-TosLocalProcessHistoryArchiveEnvironmentStrict {
    [CmdletBinding()]
    param([Parameter(Mandatory = $true)][string]$Path)

    $values = @{}
    $lines = if (Test-Path -LiteralPath $Path -PathType Leaf) {
        [System.IO.File]::ReadAllLines($Path, [System.Text.Encoding]::UTF8)
    } else {
        $values["TOS_PROCESS_HISTORY_ARCHIVE_MODE"] = "disabled"
        @()
    }
    foreach ($line in $lines) {
        $trimmed = $line.Trim()
        if ([string]::IsNullOrWhiteSpace($trimmed) -or $trimmed.StartsWith("#")) {
            continue
        }
        $separator = $trimmed.IndexOf("=")
        if ($separator -le 0) {
            throw "Process history archive private environment contains an invalid line; use KEY=value syntax."
        }
        $name = $trimmed.Substring(0, $separator).Trim()
        $value = $trimmed.Substring($separator + 1).Trim()
        if ($name -notin $script:TosProcessHistoryArchiveEnvironmentNames -or $values.ContainsKey($name)) {
            throw "Process history archive private environment contains an unsupported or duplicate key."
        }
        if (($value.StartsWith('"') -and $value.EndsWith('"')) -or ($value.StartsWith("'") -and $value.EndsWith("'"))) {
            $value = $value.Substring(1, $value.Length - 2)
        }
        $values[$name] = $value
    }

    $explicitMode = if ($values.ContainsKey("TOS_PROCESS_HISTORY_ARCHIVE_MODE")) {
        ([string]$values["TOS_PROCESS_HISTORY_ARCHIVE_MODE"]).Trim().ToLowerInvariant()
    } else {
        ""
    }
    if ($explicitMode -and $explicitMode -notin @("disabled", "local", "remote")) {
        throw "TOS_PROCESS_HISTORY_ARCHIVE_MODE must be disabled, local, or remote."
    }

    $remoteNames = @(
        "TOS_PROCESS_HISTORY_ARCHIVE_URL",
        "TOS_PROCESS_HISTORY_ARCHIVE_WRITER_ID",
        "TOS_PROCESS_HISTORY_ARCHIVE_TOKEN"
    )
    $remoteValuesPresent = @($remoteNames | Where-Object {
        $values.ContainsKey($_) -and -not [string]::IsNullOrWhiteSpace([string]$values[$_])
    }).Count
    $remoteRequested = $explicitMode -eq "remote" -or (-not $explicitMode -and $remoteValuesPresent -gt 0)
    if ($remoteRequested) {
        if ($remoteValuesPresent -ne $remoteNames.Count) {
            throw "Remote process history archive requires URL, writer ID, and token together."
        }
        $writerId = ([string]$values["TOS_PROCESS_HISTORY_ARCHIVE_WRITER_ID"]).Trim()
        if ($writerId -notmatch "^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$") {
            throw "Process history archive writer ID format is invalid."
        }
        $archiveUri = $null
        $archiveUrl = ([string]$values["TOS_PROCESS_HISTORY_ARCHIVE_URL"]).Trim()
        if (
            -not [System.Uri]::TryCreate($archiveUrl, [System.UriKind]::Absolute, [ref]$archiveUri) -or
            $archiveUri.Scheme -cne "https" -or
            -not [string]::IsNullOrEmpty($archiveUri.UserInfo) -or
            -not [string]::IsNullOrEmpty($archiveUri.Query) -or
            -not [string]::IsNullOrEmpty($archiveUri.Fragment) -or
            -not $archiveUri.AbsolutePath.TrimEnd("/").EndsWith("/api/process-history/result-files", [System.StringComparison]::Ordinal)
        ) {
            throw "Process history archive URL must be the registered HTTPS result-files endpoint."
        }
    }

    if ($values.Count -eq 0) {
        $values["TOS_PROCESS_HISTORY_ARCHIVE_MODE"] = "disabled"
    }
    return $values
}

function Set-TosLocalProcessHistoryArchiveEnvironment {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)]$TargetEnvironment,
        [Parameter(Mandatory = $true)][hashtable]$Values
    )

    foreach ($name in $script:TosProcessHistoryArchiveEnvironmentNames) {
        [void]$TargetEnvironment.Remove($name)
    }
    foreach ($entry in $Values.GetEnumerator()) {
        $TargetEnvironment[[string]$entry.Key] = [string]$entry.Value
    }
}

function Get-TosLocalProcessHistoryArchiveModeLabel {
    [CmdletBinding()]
    param([Parameter(Mandatory = $true)][hashtable]$Values)

    if ($Values.ContainsKey($script:TosProcessHistoryArchiveIssueKey)) {
        return "remote waiting_config (invalid private configuration ignored)"
    }
    if ($Values.ContainsKey("TOS_PROCESS_HISTORY_ARCHIVE_MODE")) {
        return ([string]$Values["TOS_PROCESS_HISTORY_ARCHIVE_MODE"]).Trim().ToLowerInvariant()
    }
    if ($Values.ContainsKey("TOS_ALLOW_REMOTE_HISTORY_ARCHIVE") -or $Values.ContainsKey("TOS_PROCESS_HISTORY_ARCHIVE_URL")) {
        return "remote (legacy configuration)"
    }
    return "local (legacy configuration)"
}

function Read-TosLocalYamlScalars {
    [CmdletBinding()]
    param([Parameter(Mandatory = $true)][string]$Path)

    if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) {
        throw "Required .tos-local/config/backend-settings.yaml is missing."
    }

    $values = @{}
    $parents = New-Object System.Collections.ArrayList
    foreach ($line in [System.IO.File]::ReadAllLines($Path, [System.Text.Encoding]::UTF8)) {
        if ([string]::IsNullOrWhiteSpace($line) -or $line.TrimStart().StartsWith("#")) {
            continue
        }
        if ($line -notmatch "^(\s*)([A-Za-z0-9_-]+):(?:\s*(.*))?$") {
            continue
        }

        $indent = $matches[1].Length
        $key = $matches[2]
        $rawValue = $matches[3]
        while ($parents.Count -gt 0 -and $parents[$parents.Count - 1].Indent -ge $indent) {
            $parents.RemoveAt($parents.Count - 1)
        }
        $pathParts = @($parents | ForEach-Object { $_.Key }) + $key
        if ([string]::IsNullOrWhiteSpace($rawValue)) {
            [void]$parents.Add([PSCustomObject]@{ Indent = $indent; Key = $key })
            continue
        }

        $value = $rawValue.Trim()
        if (($value.StartsWith('"') -and $value.EndsWith('"')) -or ($value.StartsWith("'") -and $value.EndsWith("'"))) {
            $value = $value.Substring(1, $value.Length - 2)
        } elseif ($value.Contains(" #")) {
            $value = $value.Substring(0, $value.IndexOf(" #")).TrimEnd()
        }
        $values[($pathParts -join ".")] = $value
    }
    return $values
}

function Get-TosRequiredLocalValue {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)][hashtable]$Values,
        [Parameter(Mandatory = $true)][string]$Name
    )

    if (-not $Values.ContainsKey($Name) -or [string]::IsNullOrWhiteSpace([string]$Values[$Name])) {
        throw "Required local setting $Name is missing."
    }
    return [string]$Values[$Name]
}

function Get-TosInsightDatasourceEnvironment {
    [CmdletBinding()]
    param([Parameter(Mandatory = $true)][string]$RepoRoot)

    $settingsPath = Join-Path $RepoRoot ".tos-local\config\backend-settings.yaml"
    $settings = Read-TosLocalYamlScalars -Path $settingsPath
    $hostValue = Get-TosRequiredLocalValue -Values $settings -Name "database.mysql.host"
    $portValue = Get-TosRequiredLocalValue -Values $settings -Name "database.mysql.port"
    $databaseValue = Get-TosRequiredLocalValue -Values $settings -Name "database.mysql.database"
    $username = Get-TosRequiredLocalValue -Values $settings -Name "database.mysql.username"
    $password = Get-TosRequiredLocalValue -Values $settings -Name "database.mysql.password"

    if ($hostValue -ne "127.0.0.1" -or [int]$portValue -ne 3307 -or $databaseValue -ne "tos" -or $username -ne "tos_app") {
        throw "Homepage insight datasource must use the local tos_app account and tos schema on 127.0.0.1:3307."
    }

    # Unary comma prevents PowerShell from enumerating the hashtable on output.
    return ,@{
        TOS_INSIGHT_DATASOURCE_URL = "jdbc:mysql://127.0.0.1:3307/tos?useUnicode=true&characterEncoding=utf8&serverTimezone=UTC&useSSL=false&allowPublicKeyRetrieval=true"
        TOS_INSIGHT_DATASOURCE_USERNAME = $username
        TOS_INSIGHT_DATASOURCE_PASSWORD = $password
        TOS_INSIGHT_DATASOURCE_TENANTISOLATIONENABLED = "false"
    }
}

function Set-TosInsightDatasourceProcessEnvironment {
    [CmdletBinding()]
    param([Parameter(Mandatory = $true)][string]$RepoRoot)

    $values = Get-TosInsightDatasourceEnvironment -RepoRoot $RepoRoot
    foreach ($entry in $values.GetEnumerator()) {
        [Environment]::SetEnvironmentVariable(
            [string]$entry.Key,
            [string]$entry.Value,
            [EnvironmentVariableTarget]::Process
        )
    }
}

function Set-TosInsightDatasourceChildEnvironment {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)][string]$RepoRoot,
        # Windows PowerShell 5.1 exposes ProcessStartInfo.Environment through a
        # GenericAdapter. It supports indexed writes but cannot bind to IDictionary.
        [Parameter(Mandatory = $true)]$TargetEnvironment
    )

    $values = Get-TosInsightDatasourceEnvironment -RepoRoot $RepoRoot
    foreach ($entry in $values.GetEnumerator()) {
        $TargetEnvironment[[string]$entry.Key] = [string]$entry.Value
    }
}
