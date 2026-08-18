Set-StrictMode -Version Latest

function Read-TosIdentityEnvironment {
    [CmdletBinding()]
    param([Parameter(Mandatory = $true)][string]$Path)

    if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) {
        throw "Required local identity .env file is missing."
    }

    $values = @{}
    foreach ($line in [System.IO.File]::ReadAllLines($Path, [System.Text.Encoding]::UTF8)) {
        if ([string]::IsNullOrWhiteSpace($line) -or $line.TrimStart().StartsWith("#") -or $line.TrimStart().StartsWith("!")) {
            continue
        }
        if ($line -notmatch "^\s*([^=:\s]+)\s*[=:]\s*(.*)$") {
            throw "Identity .env contains an unsupported line; use KEY=value syntax."
        }
        $name = $matches[1].Trim()
        if ($values.ContainsKey($name)) {
            throw "Identity .env contains duplicate key $name."
        }
        $values[$name] = $matches[2].Trim()
    }
    return $values
}

function Get-TosIdentityEnvironmentValue {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)][hashtable]$Values,
        [Parameter(Mandatory = $true)][string]$Name,
        [switch]$Required,
        [string]$DefaultValue = ""
    )

    if ($Values.ContainsKey($Name) -and -not [string]::IsNullOrWhiteSpace([string]$Values[$Name])) {
        return [string]$Values[$Name]
    }
    if ($Required) {
        throw "Required local setting $Name is missing."
    }
    return $DefaultValue
}
