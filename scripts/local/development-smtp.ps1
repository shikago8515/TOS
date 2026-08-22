function Read-TosDevelopmentMailYamlScalars {
    param([Parameter(Mandatory = $true)][string]$Path)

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

function Get-TosDevelopmentMailRequiredValue {
    param(
        [Parameter(Mandatory = $true)][hashtable]$Values,
        [Parameter(Mandatory = $true)][string]$Name
    )

    if (-not $Values.ContainsKey($Name) -or [string]::IsNullOrWhiteSpace([string]$Values[$Name])) {
        throw "The configured development SMTP source is missing a required email setting."
    }
    return ([string]$Values[$Name]).Trim()
}

function Get-TosDevelopmentSmtpConfiguration {
    [CmdletBinding()]
    param(
        [AllowEmptyString()][string]$ConfigPath = "",
        [AllowEmptyString()][string]$BaseDirectory = ""
    )

    if ([string]::IsNullOrWhiteSpace($ConfigPath)) {
        return $null
    }

    $candidate = if ([System.IO.Path]::IsPathRooted($ConfigPath)) {
        $ConfigPath
    } elseif ([string]::IsNullOrWhiteSpace($BaseDirectory)) {
        $ConfigPath
    } else {
        Join-Path $BaseDirectory $ConfigPath
    }
    $resolvedPath = [System.IO.Path]::GetFullPath($candidate)
    if (-not (Test-Path -LiteralPath $resolvedPath -PathType Leaf)) {
        throw "The configured development SMTP source file does not exist."
    }

    # Read only email.* so unrelated settings from the source YAML cannot affect TOS.
    $values = Read-TosDevelopmentMailYamlScalars -Path $resolvedPath
    $hostName = Get-TosDevelopmentMailRequiredValue -Values $values -Name "email.smtp-host"
    $portText = Get-TosDevelopmentMailRequiredValue -Values $values -Name "email.smtp-port"
    $username = Get-TosDevelopmentMailRequiredValue -Values $values -Name "email.send-email"
    $authorizationCode = Get-TosDevelopmentMailRequiredValue -Values $values -Name "email.auth-code"

    $port = 0
    if (-not [int]::TryParse($portText, [ref]$port) -or $port -ne 465 -or
        $hostName -ne "smtp.qq.com" -or $username -notmatch "^[^@\s]+@qq\.com$") {
        throw "The development SMTP source must describe QQ SMTP over implicit SSL on port 465."
    }
    if ($authorizationCode -match "(?i)^(?:replace|change|example|placeholder|password|auth-code)") {
        throw "The configured development SMTP authorization code is a placeholder."
    }

    return [PSCustomObject]@{
        Host = $hostName
        Port = $port
        Username = $username
        Password = $authorizationCode
        Protocol = "smtp"
        AuthEnabled = $true
        StartTlsEnabled = $false
        SslEnabled = $true
        SslProtocols = "TLSv1.2"
    }
}

function Set-TosDevelopmentSmtpEnvironment {
    param(
        [Parameter(Mandatory = $true)]$TargetEnvironment,
        [Parameter(Mandatory = $true)]$Configuration
    )

    $mailEnvironment = @{
        TOS_IDENTITY_SMTP_HOST = $Configuration.Host
        TOS_IDENTITY_SMTP_PORT = [string]$Configuration.Port
        TOS_IDENTITY_SMTP_USERNAME = $Configuration.Username
        TOS_IDENTITY_SMTP_PASSWORD = $Configuration.Password
        TOS_IDENTITY_SMTP_PROTOCOL = $Configuration.Protocol
        TOS_IDENTITY_SMTP_AUTH = "true"
        TOS_IDENTITY_SMTP_STARTTLS = "false"
        TOS_IDENTITY_SMTP_STARTTLS_REQUIRED = "false"
        TOS_IDENTITY_SMTP_SSL = "true"
        TOS_IDENTITY_SMTP_SSL_PROTOCOLS = $Configuration.SslProtocols
        TOS_IDENTITY_MAIL_FROM = $Configuration.Username
        TOS_IDENTITY_MAIL_SUBJECT_PREFIX = "[TOS DEV]"
        SPRING_MAIL_HOST = $Configuration.Host
        SPRING_MAIL_PORT = [string]$Configuration.Port
        SPRING_MAIL_USERNAME = $Configuration.Username
        SPRING_MAIL_PASSWORD = $Configuration.Password
    }
    foreach ($entry in $mailEnvironment.GetEnumerator()) {
        $TargetEnvironment[$entry.Key] = [string]$entry.Value
    }
}
