Set-StrictMode -Version Latest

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
