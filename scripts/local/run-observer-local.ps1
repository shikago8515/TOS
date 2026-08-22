Set-StrictMode -Version Latest

$script:TosLocalRunObserverEnvironmentNames = @(
    "RUN_OBSERVER_ENVIRONMENT",
    "RUN_OBSERVER_INGEST_SOURCE_SYSTEM",
    "RUN_OBSERVER_INGEST_TOKEN",
    "RUN_OBSERVER_INTERNAL_TOKEN",
    "RUN_OBSERVER_SOURCE_AGENT_TOKEN",
    "RUN_OBSERVER_MYSQL_HOST",
    "RUN_OBSERVER_MYSQL_PORT",
    "RUN_OBSERVER_MYSQL_USER",
    "RUN_OBSERVER_MYSQL_PASSWORD",
    "RUN_OBSERVER_MYSQL_DATABASE",
    "RUN_OBSERVER_MYSQL_POOL_SIZE",
    "RUN_OBSERVER_INITIALIZE_SCHEMA",
    "RUN_OBSERVER_ANALYZER_PROVIDER",
    "RUN_OBSERVER_CONFIG_ENCRYPTION_KEY"
)

function Get-TosLocalRunObserverEnvironmentPath {
    param([Parameter(Mandatory = $true)][string]$RepoRoot)
    return Join-Path $RepoRoot ".tos-local\config\run-observer.env"
}

function New-TosLocalRunObserverSecret {
    param([int]$ByteCount = 32, [switch]$StandardBase64)

    $bytes = New-Object byte[] $ByteCount
    $random = [System.Security.Cryptography.RandomNumberGenerator]::Create()
    try {
        $random.GetBytes($bytes)
    } finally {
        $random.Dispose()
    }
    $value = [Convert]::ToBase64String($bytes)
    if ($StandardBase64) {
        return $value
    }
    return $value.TrimEnd("=").Replace("+", "-").Replace("/", "_")
}

function Read-TosLocalRunObserverEnvironmentFile {
    param([Parameter(Mandatory = $true)][string]$Path)

    if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) {
        throw "Run Observer private environment file is missing under .tos-local/config."
    }
    $values = @{}
    foreach ($line in [System.IO.File]::ReadAllLines($Path, [System.Text.Encoding]::UTF8)) {
        $trimmed = $line.Trim()
        if ([string]::IsNullOrWhiteSpace($trimmed) -or $trimmed.StartsWith("#")) {
            continue
        }
        $separator = $trimmed.IndexOf("=")
        if ($separator -le 0) {
            throw "Run Observer private environment file contains an invalid line."
        }
        $name = $trimmed.Substring(0, $separator).Trim()
        $value = $trimmed.Substring($separator + 1).Trim()
        if ($name -notin $script:TosLocalRunObserverEnvironmentNames -or $values.ContainsKey($name)) {
            throw "Run Observer private environment file contains an unsupported or duplicate key."
        }
        $values[$name] = $value
    }
    Assert-TosLocalRunObserverEnvironment -Values $values
    return $values
}

function Assert-TosLocalRunObserverEnvironment {
    param([Parameter(Mandatory = $true)][hashtable]$Values)

    foreach ($name in $script:TosLocalRunObserverEnvironmentNames) {
        if (-not $Values.ContainsKey($name) -or [string]::IsNullOrWhiteSpace([string]$Values[$name])) {
            throw "Run Observer private environment is missing required key $name."
        }
        if ([string]$Values[$name] -match "(?i)(replace-|change-me|example)") {
            throw "Run Observer private environment still contains a placeholder."
        }
    }
    $fixedValues = @{
        RUN_OBSERVER_ENVIRONMENT = "local"
        RUN_OBSERVER_INGEST_SOURCE_SYSTEM = "tos"
        RUN_OBSERVER_MYSQL_HOST = "127.0.0.1"
        RUN_OBSERVER_MYSQL_PORT = "3307"
        RUN_OBSERVER_MYSQL_USER = "tos_observer"
        RUN_OBSERVER_MYSQL_DATABASE = "tos_run_observer"
        RUN_OBSERVER_INITIALIZE_SCHEMA = "true"
        RUN_OBSERVER_ANALYZER_PROVIDER = "rules"
    }
    foreach ($entry in $fixedValues.GetEnumerator()) {
        if ([string]$Values[$entry.Key] -cne [string]$entry.Value) {
            throw "Run Observer private environment key $($entry.Key) must use the supported local value."
        }
    }
    $tokens = @(
        [string]$Values["RUN_OBSERVER_INGEST_TOKEN"],
        [string]$Values["RUN_OBSERVER_INTERNAL_TOKEN"],
        [string]$Values["RUN_OBSERVER_SOURCE_AGENT_TOKEN"]
    )
    if (@($tokens | Where-Object { $_.Length -lt 32 }).Count -gt 0 -or @($tokens | Sort-Object -Unique).Count -ne 3) {
        throw "Run Observer requires three different local tokens of at least 32 characters."
    }
    try {
        $encryptionKey = [Convert]::FromBase64String([string]$Values["RUN_OBSERVER_CONFIG_ENCRYPTION_KEY"])
    } catch {
        throw "Run Observer configuration encryption key must be valid base64."
    }
    if ($encryptionKey.Length -ne 32) {
        throw "Run Observer configuration encryption key must decode to exactly 32 bytes."
    }
}

function New-TosLocalRunObserverEnvironmentFile {
    param([Parameter(Mandatory = $true)][string]$Path)

    $directory = Split-Path -Parent $Path
    [void][System.IO.Directory]::CreateDirectory($directory)
    $values = [ordered]@{
        RUN_OBSERVER_ENVIRONMENT = "local"
        RUN_OBSERVER_INGEST_SOURCE_SYSTEM = "tos"
        RUN_OBSERVER_INGEST_TOKEN = New-TosLocalRunObserverSecret
        RUN_OBSERVER_INTERNAL_TOKEN = New-TosLocalRunObserverSecret
        RUN_OBSERVER_SOURCE_AGENT_TOKEN = New-TosLocalRunObserverSecret
        RUN_OBSERVER_MYSQL_HOST = "127.0.0.1"
        RUN_OBSERVER_MYSQL_PORT = "3307"
        RUN_OBSERVER_MYSQL_USER = "tos_observer"
        RUN_OBSERVER_MYSQL_PASSWORD = New-TosLocalRunObserverSecret
        RUN_OBSERVER_MYSQL_DATABASE = "tos_run_observer"
        RUN_OBSERVER_MYSQL_POOL_SIZE = "8"
        RUN_OBSERVER_INITIALIZE_SCHEMA = "true"
        RUN_OBSERVER_ANALYZER_PROVIDER = "rules"
        RUN_OBSERVER_CONFIG_ENCRYPTION_KEY = New-TosLocalRunObserverSecret -StandardBase64
    }
    $lines = @($values.GetEnumerator() | ForEach-Object { "$($_.Key)=$($_.Value)" })
    [System.IO.File]::WriteAllLines($Path, $lines, (New-Object System.Text.UTF8Encoding($false)))
    return Read-TosLocalRunObserverEnvironmentFile -Path $Path
}

function Assert-TosLocalDockerContext {
    foreach ($name in @("DOCKER_HOST", "DOCKER_CONTEXT", "DOCKER_TLS_VERIFY", "DOCKER_CERT_PATH")) {
        if (-not [string]::IsNullOrWhiteSpace([Environment]::GetEnvironmentVariable($name, "Process"))) {
            throw "Run Observer local setup requires Docker environment overrides to be unset."
        }
    }
    $context = @(& docker context show 2>$null)
    if ($LASTEXITCODE -ne 0 -or $context.Count -ne 1 -or $context[0].Trim() -notin @("default", "desktop-linux")) {
        throw "Run Observer local setup requires the approved local Docker context."
    }
}

function Initialize-TosLocalRunObserverDatabase {
    param([Parameter(Mandatory = $true)][hashtable]$Values)

    [void](Get-Command docker -ErrorAction Stop)
    Assert-TosLocalDockerContext
    $container = "luenthai-agent-control-mysql"
    $inspection = @(& docker inspect --format "{{.State.Running}}|{{.Config.Image}}" $container 2>$null)
    if ($LASTEXITCODE -ne 0 -or $inspection.Count -ne 1 -or $inspection[0] -notmatch '^true\|mysql:8\.4(?:\.\d+)?(?:$|[-@])') {
        throw "Run Observer requires the approved local MySQL 8.4 container."
    }
    $password = [string]$Values["RUN_OBSERVER_MYSQL_PASSWORD"]
    if ($password -notmatch '^[A-Za-z0-9_-]{32,128}$') {
        throw "Run Observer local database password has an unsupported shape."
    }
    $sql = @"
CREATE DATABASE IF NOT EXISTS tos_run_observer DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE USER IF NOT EXISTS 'tos_observer'@'%' IDENTIFIED BY '$password';
ALTER USER 'tos_observer'@'%' IDENTIFIED BY '$password';
REVOKE ALL PRIVILEGES, GRANT OPTION FROM 'tos_observer'@'%';
GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, ALTER, DROP, INDEX, REFERENCES, CREATE TEMPORARY TABLES ON tos_run_observer.* TO 'tos_observer'@'%';
FLUSH PRIVILEGES;
"@
    $output = @($sql | & docker exec -i $container sh -lc 'MYSQL_PWD=$MYSQL_ROOT_PASSWORD exec mysql -uroot --batch --skip-column-names' 2>&1)
    if ($LASTEXITCODE -ne 0) {
        throw "Run Observer local database initialization failed; database output was suppressed."
    }
}

function Initialize-TosLocalRunObserver {
    param([Parameter(Mandatory = $true)][string]$RepoRoot)

    $path = Get-TosLocalRunObserverEnvironmentPath -RepoRoot $RepoRoot
    $values = if (Test-Path -LiteralPath $path -PathType Leaf) {
        Read-TosLocalRunObserverEnvironmentFile -Path $path
    } else {
        New-TosLocalRunObserverEnvironmentFile -Path $path
    }
    Initialize-TosLocalRunObserverDatabase -Values $values
    return $values
}

function Set-TosLocalRunObserverProcessEnvironment {
    param(
        # Windows PowerShell 5.1 exposes ProcessStartInfo.Environment through a
        # generic adapter that supports indexed writes but cannot bind to IDictionary.
        [Parameter(Mandatory = $true)]$TargetEnvironment,
        [Parameter(Mandatory = $true)][hashtable]$Values,
        [Parameter(Mandatory = $true)][string]$RepoRoot
    )

    foreach ($entry in $Values.GetEnumerator()) {
        $TargetEnvironment[[string]$entry.Key] = [string]$entry.Value
    }
    $runtimeDirectory = Join-Path $RepoRoot ".tos-local\data\run-observer"
    [void][System.IO.Directory]::CreateDirectory($runtimeDirectory)
    $TargetEnvironment["RUN_OBSERVER_AGENT_RUNTIME_TRACE_PATH"] = Join-Path $runtimeDirectory "agent-runtime.sqlite3"
}

function Set-TosBackendRunObserverEnvironment {
    param(
        [Parameter(Mandatory = $true)]$TargetEnvironment,
        [Parameter(Mandatory = $true)][hashtable]$Values
    )

    $TargetEnvironment["RUN_OBSERVER_URL"] = "http://127.0.0.1:8090"
    foreach ($name in @("RUN_OBSERVER_INGEST_TOKEN", "RUN_OBSERVER_INTERNAL_TOKEN", "RUN_OBSERVER_SOURCE_AGENT_TOKEN")) {
        $TargetEnvironment[$name] = [string]$Values[$name]
    }
    $TargetEnvironment["RUN_OBSERVER_SOURCE_SYSTEM"] = "tos"
    $TargetEnvironment["RUN_OBSERVER_ENVIRONMENT"] = "local"
}
