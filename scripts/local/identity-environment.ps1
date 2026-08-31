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

function Get-TosLocalRunMonitorProxySecret {
    [CmdletBinding()]
    param([Parameter(Mandatory = $true)][string]$GatewaySecret)

    $normalizedSecret = $GatewaySecret.Trim()
    if ($normalizedSecret.Length -lt 32) {
        throw "TOS_IDENTITY_GATEWAY_SECRET must contain at least 32 characters."
    }

    $hmac = New-Object System.Security.Cryptography.HMACSHA256
    try {
        $hmac.Key = [System.Text.Encoding]::UTF8.GetBytes($normalizedSecret)
        $digest = $hmac.ComputeHash(
            [System.Text.Encoding]::UTF8.GetBytes("tos-local-run-monitor-proxy-v1")
        )
        return ([System.BitConverter]::ToString($digest)).Replace("-", "").ToLowerInvariant()
    } finally {
        $hmac.Dispose()
    }
}
