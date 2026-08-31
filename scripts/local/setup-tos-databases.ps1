[CmdletBinding()]
param()

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$scriptRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$repoRoot = [System.IO.Path]::GetFullPath((Join-Path $scriptRoot "..\.."))
$backendRoot = Join-Path $repoRoot "tms-backend"
$identityRoot = Join-Path $repoRoot "tms-identity-service"
$identityEnvPath = Join-Path $identityRoot ".env"
$localStateRoot = Join-Path $repoRoot ".tos-local"
$localSettingsPath = Join-Path $localStateRoot "config\backend-settings.yaml"
$legacySettingsPath = Join-Path $backendRoot "config\settings.local.yaml"
$mysqlContainer = "luenthai-agent-control-mysql"
$redisContainer = "luenthai-agent-control-redis"
$mysqlHost = "127.0.0.1"
$mysqlPort = 3307
$redisHost = "127.0.0.1"
$redisPort = 6380
$tosSchema = "tos"
$identitySchema = "tos_identity"
$tosUser = "tos_app"
$identityUser = "tos_identity_app"
$accountHost = "%"
$requiredPrivileges = @(
    "ALTER",
    "CREATE",
    "DELETE",
    "INDEX",
    "INSERT",
    "REFERENCES",
    "SELECT",
    "UPDATE"
)

function Write-Step {
    param([Parameter(Mandatory = $true)][string]$Message)
    Write-Host "[local-db] $Message"
}

function Assert-CommandAvailable {
    param([Parameter(Mandatory = $true)][string]$Name)
    if (-not (Get-Command $Name -ErrorAction SilentlyContinue)) {
        throw "Required local command is unavailable: $Name"
    }
}

function Assert-GitIgnored {
    param([Parameter(Mandatory = $true)][string]$RelativePath)
    & git -C $repoRoot check-ignore --quiet -- $RelativePath 2>$null
    if ($LASTEXITCODE -ne 0) {
        throw "Refusing to write a local secret file that is not ignored by Git: $RelativePath"
    }
}

function Assert-LocalDockerContext {
    foreach ($name in @("DOCKER_TLS_VERIFY", "DOCKER_CERT_PATH")) {
        if (-not [string]::IsNullOrWhiteSpace([Environment]::GetEnvironmentVariable($name, "Process"))) {
            throw "Refusing Docker TLS environment override: $name"
        }
    }
    $dockerHostOverride = [Environment]::GetEnvironmentVariable("DOCKER_HOST", "Process")
    if (-not [string]::IsNullOrWhiteSpace($dockerHostOverride) -and
        $dockerHostOverride -notmatch '^npipe:////\./pipe/(docker_engine|dockerDesktopLinuxEngine)$') {
        throw "Refusing a non-local DOCKER_HOST override."
    }
    $contextOverride = [Environment]::GetEnvironmentVariable("DOCKER_CONTEXT", "Process")
    if (-not [string]::IsNullOrWhiteSpace($contextOverride) -and $contextOverride -notin @("default", "desktop-linux")) {
        throw "Refusing a non-local DOCKER_CONTEXT override."
    }
    $activeContext = (Get-DockerOutput -Arguments @("context", "show"))[0].Trim()
    if ($activeContext -notin @("default", "desktop-linux")) {
        throw "Refusing Docker context: $activeContext"
    }
    $endpoint = (Get-DockerOutput -Arguments @("context", "inspect", "--format={{.Endpoints.docker.Host}}", $activeContext))[0].Trim()
    if ($endpoint -notmatch '^npipe:////\./pipe/(docker_engine|dockerDesktopLinuxEngine)$') {
        throw "Docker context does not use an approved local Windows named pipe."
    }
}

function Get-DockerOutput {
    param([Parameter(Mandatory = $true)][string[]]$Arguments)
    $previousErrorAction = $ErrorActionPreference
    try {
        $ErrorActionPreference = "Continue"
        $output = @(& docker @Arguments 2>&1)
        $exitCode = $LASTEXITCODE
    }
    finally {
        $ErrorActionPreference = $previousErrorAction
    }
    if ($exitCode -ne 0) {
        throw "The local Docker command failed. Confirm Docker Desktop is running and docker_engine is accessible."
    }
    $lines = @($output | ForEach-Object { $_.ToString() })
    Write-Output -NoEnumerate $lines
}

function Assert-LocalContainer {
    param(
        [Parameter(Mandatory = $true)][string]$Container,
        [Parameter(Mandatory = $true)][string]$ImagePrefix,
        [Parameter(Mandatory = $true)][string]$ContainerPort,
        [Parameter(Mandatory = $true)][string]$ExpectedBinding
    )

    $running = Get-DockerOutput -Arguments @(
        "ps", "--filter", "name=^/$Container`$", "--filter", "status=running", "--format={{.Names}}"
    )
    if ($running.Count -ne 1 -or $running[0].Trim() -ne $Container) {
        throw "Required local container is not running: $Container"
    }

    $image = (Get-DockerOutput -Arguments @("inspect", "--format={{.Config.Image}}", $Container))[0].Trim()
    if (-not $image.StartsWith($ImagePrefix, [System.StringComparison]::OrdinalIgnoreCase)) {
        throw "Container $Container does not use the required image prefix: $ImagePrefix"
    }

    $bindings = Get-DockerOutput -Arguments @("port", $Container, $ContainerPort)
    if ($bindings.Count -ne 1 -or $bindings[0].Trim() -ne $ExpectedBinding) {
        throw "Container $Container must bind only to $ExpectedBinding."
    }
}

function Invoke-MySqlRootSql {
    param(
        [Parameter(Mandatory = $true)][string]$Sql,
        [switch]$ContainsSecret
    )

    $previousErrorAction = $ErrorActionPreference
    try {
        $ErrorActionPreference = "Continue"
        $output = @(
            $Sql |
                & docker exec -i $mysqlContainer sh -lc 'MYSQL_PWD=$MYSQL_ROOT_PASSWORD exec mysql -uroot --batch --skip-column-names' 2>&1
        )
        $exitCode = $LASTEXITCODE
    }
    finally {
        $ErrorActionPreference = $previousErrorAction
    }
    if ($exitCode -ne 0) {
        if ($ContainsSecret) {
            throw "Local MySQL account setup failed. Database output was suppressed to protect credentials."
        }
        $safeDetail = ($output | ForEach-Object { $_.ToString() }) -join " | "
        throw "Local MySQL command failed: $safeDetail"
    }
    $lines = @($output | ForEach-Object { $_.ToString() })
    Write-Output -NoEnumerate $lines
}

function New-LocalPassword {
    $bytes = New-Object byte[] 32
    $generator = [System.Security.Cryptography.RandomNumberGenerator]::Create()
    try {
        $generator.GetBytes($bytes)
    }
    finally {
        $generator.Dispose()
    }
    $random = [Convert]::ToBase64String($bytes).TrimEnd("=").Replace("+", "-").Replace("/", "_")
    return "TosL_9$random"
}

function ConvertFrom-DotEnvValue {
    param([Parameter(Mandatory = $true)][AllowEmptyString()][string]$Value)
    $normalized = $Value.Trim()
    if ($normalized.Length -ge 2) {
        $first = $normalized[0]
        $last = $normalized[$normalized.Length - 1]
        if (($first -eq '"' -and $last -eq '"') -or ($first -eq "'" -and $last -eq "'")) {
            return $normalized.Substring(1, $normalized.Length - 2)
        }
    }
    return $normalized
}

function Read-DotEnvValues {
    param([Parameter(Mandatory = $true)][string]$Path)
    $values = @{}
    foreach ($line in Get-Content -LiteralPath $Path -Encoding UTF8) {
        if ($line -match '^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$') {
            $values[$matches[1]] = ConvertFrom-DotEnvValue -Value $matches[2]
        }
    }
    return $values
}

function Assert-DotEnvHasNoSpringOverrides {
    param([Parameter(Mandatory = $true)][string]$Path)
    foreach ($line in Get-Content -LiteralPath $Path -Encoding UTF8) {
        if ($line -match '^\s*(spring|server|management|flyway|logging)[._-]' -or
            $line -match '^\s*(?:export\s+)?(SERVER|MANAGEMENT|SPRING|FLYWAY|LOGGING)_[A-Za-z0-9_]*\s*=') {
            throw "identity .env must not contain direct Spring, server, management, Flyway, or logging property keys."
        }
    }
}

function Test-PrivateValueIsPlaceholder {
    param([AllowNull()][string]$Value)
    if ([string]::IsNullOrWhiteSpace($Value)) {
        return $true
    }
    $candidate = $Value.Trim()
    return ($candidate -match '^<[^>]+>$' -or
        $candidate -match '^(?i:(?:replace|generate|change|example|placeholder|todo)(?:[-_ ].*)?)$')
}

function Get-RequiredPrivateValue {
    param(
        [Parameter(Mandatory = $true)][hashtable]$Values,
        [Parameter(Mandatory = $true)][string]$Key
    )
    if (-not $Values.ContainsKey($Key) -or (Test-PrivateValueIsPlaceholder -Value ([string]$Values[$Key]))) {
        throw "identity .env must contain a real private value for $Key; example placeholders are refused."
    }
    return ([string]$Values[$Key]).Trim()
}

function Assert-BootstrapPasswordPolicy {
    param([Parameter(Mandatory = $true)][string]$Password)
    $categoryCount = 0
    if ($Password -cmatch '\p{Ll}') { $categoryCount++ }
    if ($Password -cmatch '\p{Lu}') { $categoryCount++ }
    if ($Password -match '\p{Nd}') { $categoryCount++ }
    if ($Password -match '[^\p{L}\p{N}]') { $categoryCount++ }
    if ($Password.Length -lt 12 -or $Password.Length -gt 128 -or
        [System.Text.Encoding]::UTF8.GetByteCount($Password) -gt 72 -or $categoryCount -lt 3) {
        throw "TOS_IDENTITY_BOOTSTRAP_PASSWORD does not satisfy the identity service password policy."
    }
}

function Assert-IdentityPrivateConfiguration {
    param(
        [Parameter(Mandatory = $true)][hashtable]$Values,
        [Parameter(Mandatory = $true)][bool]$RequiresBootstrap
    )

    $gatewaySecret = Get-RequiredPrivateValue -Values $Values -Key "TOS_IDENTITY_GATEWAY_SECRET"
    if ($gatewaySecret.Length -lt 32) {
        throw "TOS_IDENTITY_GATEWAY_SECRET must contain at least 32 characters."
    }

    $verificationKey = if ($Values.ContainsKey("TOS_IDENTITY_VERIFICATION_SECRET")) {
        "TOS_IDENTITY_VERIFICATION_SECRET"
    }
    else {
        "TOS_IDENTITY_VERIFICATION_HMAC_SECRET"
    }
    $verificationSecret = Get-RequiredPrivateValue -Values $Values -Key $verificationKey
    if ($verificationSecret.Length -lt 32) {
        throw "$verificationKey must contain at least 32 characters."
    }

    $bootstrapKeys = @(
        "TOS_IDENTITY_BOOTSTRAP_USERNAME",
        "TOS_IDENTITY_BOOTSTRAP_EMAIL",
        "TOS_IDENTITY_BOOTSTRAP_PASSWORD",
        "TOS_IDENTITY_BOOTSTRAP_DISPLAY_NAME"
    )
    foreach ($key in $bootstrapKeys) {
        if ($Values.ContainsKey($key)) {
            Get-RequiredPrivateValue -Values $Values -Key $key | Out-Null
        }
    }
    if ($Values.ContainsKey("TOS_IDENTITY_BOOTSTRAP_PASSWORD")) {
        $bootstrapPassword = Get-RequiredPrivateValue -Values $Values -Key "TOS_IDENTITY_BOOTSTRAP_PASSWORD"
        Assert-BootstrapPasswordPolicy -Password $bootstrapPassword
    }
    if ($RequiresBootstrap) {
        foreach ($key in $bootstrapKeys) {
            Get-RequiredPrivateValue -Values $Values -Key $key | Out-Null
        }
    }
}

function Get-FreeLoopbackPort {
    $listener = New-Object System.Net.Sockets.TcpListener([System.Net.IPAddress]::Loopback, 0)
    try {
        $listener.Start()
        return ([System.Net.IPEndPoint]$listener.LocalEndpoint).Port
    }
    finally {
        $listener.Stop()
    }
}

function Update-DotEnvValues {
    param(
        [Parameter(Mandatory = $true)][string]$Path,
        [Parameter(Mandatory = $true)][hashtable]$Updates
    )

    $result = New-Object System.Collections.Generic.List[string]
    $written = @{}
    foreach ($line in Get-Content -LiteralPath $Path -Encoding UTF8) {
        if ($line -match '^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=') {
            $key = $matches[1]
            if ($Updates.ContainsKey($key)) {
                if (-not $written.ContainsKey($key)) {
                    $result.Add("$key=$($Updates[$key])")
                    $written[$key] = $true
                }
                continue
            }
        }
        $result.Add($line)
    }
    foreach ($key in ($Updates.Keys | Sort-Object)) {
        if (-not $written.ContainsKey($key)) {
            $result.Add("$key=$($Updates[$key])")
        }
    }

    $encoding = New-Object System.Text.UTF8Encoding($false)
    $temporaryPath = "$Path.tmp"
    try {
        [System.IO.File]::WriteAllText($temporaryPath, (($result -join "`n") + "`n"), $encoding)
        Move-Item -LiteralPath $temporaryPath -Destination $Path -Force
    }
    finally {
        if (Test-Path -LiteralPath $temporaryPath) {
            Remove-Item -LiteralPath $temporaryPath -Force
        }
    }
}

function Read-ManagedSettingsPassword {
    $candidatePath = if (Test-Path -LiteralPath $localSettingsPath) { $localSettingsPath } elseif (Test-Path -LiteralPath $legacySettingsPath) { $legacySettingsPath } else { $null }
    if ($null -eq $candidatePath) {
        return $null
    }
    $text = Get-Content -LiteralPath $candidatePath -Encoding UTF8 -Raw
    if (-not $text.StartsWith("# Managed by scripts/local/setup-tos-databases.ps1")) {
        throw "The existing settings.local.yaml is not managed by this script; refusing to overwrite it."
    }
    if ($text -match '(?m)^\s{4}password:\s+''([A-Za-z0-9_-]{16,128})''\s*$') {
        return $matches[1]
    }
    return $null
}

function Assert-LegacySettingsCanBeMigrated {
    param([Parameter(Mandatory = $true)][string]$Path)
    if (-not (Test-Path -LiteralPath $Path)) {
        return
    }
    $firstLine = @(Get-Content -LiteralPath $Path -Encoding UTF8 -TotalCount 1)
    if ($firstLine.Count -ne 1 -or
        -not $firstLine[0].StartsWith("# Managed by scripts/local/setup-tos-databases.ps1")) {
        throw "Legacy settings.local.yaml is unmanaged; refusing before any database changes."
    }
}

function Test-AppCredential {
    param(
        [Parameter(Mandatory = $true)][string]$User,
        [Parameter(Mandatory = $true)][string]$Schema,
        [Parameter(Mandatory = $true)][string]$Password
    )
    $previous = [Environment]::GetEnvironmentVariable("MYSQL_PWD", "Process")
    $previousErrorAction = $ErrorActionPreference
    try {
        [Environment]::SetEnvironmentVariable("MYSQL_PWD", $Password, "Process")
        $ErrorActionPreference = "Continue"
        $probe = @(
            "SELECT 1;" |
                & docker exec -i --env MYSQL_PWD $mysqlContainer mysql --protocol=tcp --host=127.0.0.1 --port=3306 --user=$User --database=$Schema --batch --skip-column-names 2>$null
        )
        $exitCode = $LASTEXITCODE
        return ($exitCode -eq 0 -and $probe.Count -eq 1 -and $probe[0].ToString().Trim() -eq "1")
    }
    finally {
        $ErrorActionPreference = $previousErrorAction
        [Environment]::SetEnvironmentVariable("MYSQL_PWD", $previous, "Process")
    }
}

function Test-AppQueryDenied {
    param(
        [Parameter(Mandatory = $true)][string]$User,
        [Parameter(Mandatory = $true)][string]$Schema,
        [Parameter(Mandatory = $true)][string]$Password,
        [Parameter(Mandatory = $true)][string]$DeniedSchema,
        [Parameter(Mandatory = $true)][string]$DeniedTable
    )
    $previous = [Environment]::GetEnvironmentVariable("MYSQL_PWD", "Process")
    $previousErrorAction = $ErrorActionPreference
    try {
        [Environment]::SetEnvironmentVariable("MYSQL_PWD", $Password, "Process")
        $ErrorActionPreference = "Continue"
        $output = @(
            "SELECT COUNT(*) FROM ``$DeniedSchema``.``$DeniedTable``;" |
                & docker exec -i --env MYSQL_PWD $mysqlContainer mysql --protocol=tcp --host=127.0.0.1 --port=3306 --user=$User --database=$Schema --batch --skip-column-names 2>$null
        )
        $exitCode = $LASTEXITCODE
        return ($exitCode -ne 0)
    }
    finally {
        $ErrorActionPreference = $previousErrorAction
        [Environment]::SetEnvironmentVariable("MYSQL_PWD", $previous, "Process")
    }
}

function Get-UsablePassword {
    param(
        [Parameter(Mandatory = $true)][string]$User,
        [Parameter(Mandatory = $true)][string]$Schema,
        [AllowNull()][string]$StoredPassword,
        [Parameter(Mandatory = $true)][bool]$AccountExists
    )

    $candidate = if ($null -eq $StoredPassword) { "" } else { $StoredPassword.Trim() }
    $safeShape = $candidate -match '^[A-Za-z0-9_-]{16,128}$'
    if ($AccountExists -and $safeShape -and (Test-AppCredential -User $User -Schema $Schema -Password $candidate)) {
        return $candidate
    }
    if (-not $AccountExists -and $safeShape) {
        return $candidate
    }
    return New-LocalPassword
}

function Write-LocalBackendSettings {
    param([Parameter(Mandatory = $true)][string]$Password)
    $dataRoot = (Join-Path $localStateRoot "data\backend").Replace("\", "/")
    $content = @"
# Managed by scripts/local/setup-tos-databases.ps1. This ignored file contains a local password.
database:
  mysql:
    host: '127.0.0.1'
    port: 3307
    database: 'tos'
    username: 'tos_app'
    password: '$Password'

queue:
  mode: 'redis'
  name: 'tos.tasks.local'

redis:
  url: 'redis://127.0.0.1:6380/0'
  socket_timeout: 5

storage:
  local_files:
    enabled: true
    root: '$dataRoot'
"@
    $encoding = New-Object System.Text.UTF8Encoding($false)
    New-Item -ItemType Directory -Path (Split-Path -Parent $localSettingsPath) -Force | Out-Null
    $temporaryPath = Join-Path (Split-Path -Parent $localSettingsPath) "settings.setup.tmp.yaml"
    try {
        [System.IO.File]::WriteAllText($temporaryPath, $content, $encoding)
        Move-Item -LiteralPath $temporaryPath -Destination $localSettingsPath -Force
    }
    finally {
        if (Test-Path -LiteralPath $temporaryPath) {
            Remove-Item -LiteralPath $temporaryPath -Force
        }
    }
    if (Test-Path -LiteralPath $legacySettingsPath) {
        $legacyText = Get-Content -LiteralPath $legacySettingsPath -Encoding UTF8 -Raw
        if (-not $legacyText.StartsWith("# Managed by scripts/local/setup-tos-databases.ps1")) {
            throw "Legacy settings.local.yaml is unmanaged; refusing to delete it."
        }
        Remove-Item -LiteralPath $legacySettingsPath -Force
    }
}

function Invoke-PythonSchemaSetup {
    $venvPython = Join-Path $backendRoot ".venv\Scripts\python.exe"
    $python = if (Test-Path -LiteralPath $venvPython) { $venvPython } else { (Get-Command python).Source }
    $controlledNames = @(
        "TOS_SETTINGS_FILE",
        "TOS_MYSQL_HOST",
        "TOS_MYSQL_PORT",
        "TOS_MYSQL_DATABASE",
        "TOS_MYSQL_USERNAME",
        "TOS_MYSQL_PASSWORD",
        "TOS_MYSQL_CONNECT_TIMEOUT",
        "TOS_MYSQL_READ_TIMEOUT",
        "TOS_MYSQL_WRITE_TIMEOUT",
        "TOS_REDIS_HOST",
        "TOS_REDIS_PORT",
        "TOS_REDIS_DB",
        "TOS_REDIS_URL",
        "TOS_REDIS_PASSWORD"
    )
    $previousValues = @{}
    try {
        foreach ($name in $controlledNames) {
            $previousValues[$name] = [Environment]::GetEnvironmentVariable($name, "Process")
            [Environment]::SetEnvironmentVariable($name, $null, "Process")
        }
        $localOverrides = @{
            TOS_SETTINGS_FILE = $localSettingsPath
            TOS_MYSQL_HOST = "127.0.0.1"
            TOS_MYSQL_PORT = "3307"
            TOS_MYSQL_DATABASE = "tos"
            TOS_MYSQL_USERNAME = "tos_app"
            TOS_MYSQL_PASSWORD = $tosPassword
            TOS_REDIS_HOST = "127.0.0.1"
            TOS_REDIS_PORT = "6380"
            TOS_REDIS_DB = "0"
            TOS_REDIS_URL = "redis://127.0.0.1:6380/0"
            TOS_REDIS_PASSWORD = ""
        }
        foreach ($entry in $localOverrides.GetEnumerator()) {
            [Environment]::SetEnvironmentVariable($entry.Key, [string]$entry.Value, "Process")
        }
        if ([Environment]::GetEnvironmentVariable("TOS_MYSQL_HOST", "Process") -ne "127.0.0.1" -or
            [Environment]::GetEnvironmentVariable("TOS_MYSQL_PORT", "Process") -ne "3307" -or
            [Environment]::GetEnvironmentVariable("TOS_MYSQL_DATABASE", "Process") -ne "tos") {
            throw "Effective Python MySQL environment is not local."
        }
        Push-Location $backendRoot
        try {
            $output = @(& $python -c "from utils.mysql_store import ensure_schema; from utils.ticket_owner_schedule_store import ensure_ticket_owner_schedule_schema; ensure_schema(); ensure_ticket_owner_schedule_schema()" 2>&1)
            if ($LASTEXITCODE -ne 0) {
                throw "Python local schema setup failed."
            }
        }
        finally {
            Pop-Location
        }
    }
    finally {
        foreach ($entry in $previousValues.GetEnumerator()) {
            [Environment]::SetEnvironmentVariable($entry.Key, $entry.Value, "Process")
        }
    }
}

function Invoke-IdentityFlyway {
    param([Parameter(Mandatory = $true)][hashtable]$IdentityEnvironment)
    $maven = Get-Command mvn.cmd, mvn -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $maven) {
        throw "Maven is required to run Java Flyway."
    }

    $environmentNames = @(
        [Environment]::GetEnvironmentVariables("Process").Keys |
            ForEach-Object { $_.ToString() } |
            Where-Object {
                $_ -like "SERVER_*" -or
                $_ -like "MANAGEMENT_*" -or
                $_ -like "TOS_IDENTITY_*" -or
                $_ -like "SPRING_*" -or
                $_ -like "FLYWAY_*" -or
                $_ -like "LOGGING_*" -or
                $_ -in @("JAVA_TOOL_OPTIONS", "JDK_JAVA_OPTIONS", "_JAVA_OPTIONS", "JAVA_OPTS", "MAVEN_OPTS", "MAVEN_ARGS")
            }
    )
    $identityNames = @(
        $IdentityEnvironment.Keys |
            ForEach-Object { $_.ToString() } |
            Where-Object { $_ -eq "SERVER_ADDRESS" -or $_ -like "TOS_IDENTITY_*" }
    )
    $forcedSpringNames = @(
        "SPRING_DATASOURCE_URL",
        "SPRING_DATASOURCE_USERNAME",
        "SPRING_DATASOURCE_PASSWORD",
        "SPRING_DATA_REDIS_URL",
        "SPRING_FLYWAY_ENABLED"
    )
    $controlledNames = @($environmentNames + $identityNames + $forcedSpringNames | Sort-Object -Unique)
    $previousValues = @{}
    try {
        foreach ($name in $controlledNames) {
            $previousValues[$name] = [Environment]::GetEnvironmentVariable($name, "Process")
            [Environment]::SetEnvironmentVariable($name, $null, "Process")
        }
        foreach ($entry in $IdentityEnvironment.GetEnumerator()) {
            if ($entry.Key -eq "SERVER_ADDRESS" -or $entry.Key.StartsWith("TOS_IDENTITY_")) {
                [Environment]::SetEnvironmentVariable($entry.Key, [string]$entry.Value, "Process")
            }
        }
        $forcedSpringValues = @{
            SPRING_DATASOURCE_URL = "jdbc:mysql://127.0.0.1:3307/tos_identity?useUnicode=true&characterEncoding=utf8&serverTimezone=UTC&useSSL=false&allowPublicKeyRetrieval=true"
            SPRING_DATASOURCE_USERNAME = "tos_identity_app"
            SPRING_DATASOURCE_PASSWORD = [string]$IdentityEnvironment["TOS_IDENTITY_DB_PASSWORD"]
            SPRING_DATA_REDIS_URL = "redis://127.0.0.1:6380/5"
            SPRING_FLYWAY_ENABLED = "true"
        }
        foreach ($entry in $forcedSpringValues.GetEnumerator()) {
            [Environment]::SetEnvironmentVariable($entry.Key, [string]$entry.Value, "Process")
        }
        Push-Location $identityRoot
        try {
            $pom = Join-Path $identityRoot "pom.xml"
            $mavenRepository = Join-Path ([Environment]::GetFolderPath("UserProfile")) ".m2\repository"
            if (-not (Test-Path -LiteralPath $mavenRepository)) {
                throw "The local Maven repository is unavailable."
            }
            $packageArguments = @(
                "-q",
                "-o",
                "-Dmaven.repo.local=$mavenRepository",
                "-f", $pom,
                "-DskipTests",
                "package"
            )
            $previousErrorAction = $ErrorActionPreference
            try {
                $ErrorActionPreference = "Continue"
                & $maven.Source @packageArguments *> $null
                $packageExitCode = $LASTEXITCODE
            }
            finally {
                $ErrorActionPreference = $previousErrorAction
            }
            if ($packageExitCode -ne 0) {
                throw "Java identity Flyway/seed setup failed. Output was suppressed to protect private configuration."
            }

            $jarFiles = @(
                Get-ChildItem -LiteralPath (Join-Path $identityRoot "target") -Filter "*.jar" -File |
                    Where-Object { $_.Name -notlike "original-*" }
            )
            if ($jarFiles.Count -ne 1) {
                throw "Unable to identify the packaged identity application jar."
            }
            $javaExecutable = $null
            if (-not [string]::IsNullOrWhiteSpace($env:JAVA_HOME)) {
                $javaHomeExecutable = Join-Path $env:JAVA_HOME "bin\java.exe"
                if (Test-Path -LiteralPath $javaHomeExecutable -PathType Leaf) {
                    $javaExecutable = $javaHomeExecutable
                }
            }
            if (-not $javaExecutable) {
                $java = Get-Command java.exe, java -ErrorAction SilentlyContinue | Select-Object -First 1
                if ($java) {
                    $javaExecutable = $java.Source
                }
            }
            if (-not $javaExecutable) {
                throw "Java 21 is required to run identity Flyway."
            }
            $healthPort = Get-FreeLoopbackPort
            $javaArguments = @(
                "-jar", $jarFiles[0].FullName,
                "--server.address=127.0.0.1",
                "--server.port=$healthPort",
                "--spring.main.banner-mode=off",
                "--spring.main.log-startup-info=false",
                "--logging.level.root=OFF"
            )
            $identityProcess = $null
            try {
                $identityProcess = Start-Process -FilePath $javaExecutable -ArgumentList $javaArguments -WindowStyle Hidden -PassThru
                $deadline = [DateTime]::UtcNow.AddSeconds(60)
                $ready = $false
                while ([DateTime]::UtcNow -lt $deadline) {
                    if ($identityProcess.HasExited) {
                        break
                    }
                    try {
                        $response = Invoke-WebRequest -Uri "http://127.0.0.1:$healthPort/actuator/health/readiness" -UseBasicParsing -TimeoutSec 2
                        if ([int]$response.StatusCode -eq 200 -and [string]$response.Content -match '"status"\s*:\s*"UP"') {
                            $ready = $true
                            break
                        }
                    }
                    catch {
                        Start-Sleep -Milliseconds 500
                    }
                }
                if (-not $ready) {
                    throw "Java identity did not become ready within 60 seconds."
                }
            }
            finally {
                if ($null -ne $identityProcess) {
                    $liveProcess = Get-Process -Id $identityProcess.Id -ErrorAction SilentlyContinue
                    if ($liveProcess) {
                        Stop-Process -Id $identityProcess.Id -Force
                        $liveProcess.WaitForExit(10000) | Out-Null
                    }
                }
            }
        }
        finally {
            Pop-Location
        }
    }
    finally {
        foreach ($entry in $previousValues.GetEnumerator()) {
            [Environment]::SetEnvironmentVariable($entry.Key, $entry.Value, "Process")
        }
    }
}

function Assert-ExpectedTables {
    param(
        [Parameter(Mandatory = $true)][string]$Schema,
        [Parameter(Mandatory = $true)][string[]]$ExpectedTables
    )
    $actual = Invoke-MySqlRootSql -Sql "SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA='$Schema' AND TABLE_TYPE='BASE TABLE' ORDER BY TABLE_NAME;"
    $missing = @($ExpectedTables | Where-Object { $actual -notcontains $_ })
    $extra = @($actual | Where-Object { $ExpectedTables -notcontains $_ })
    if ($missing.Count -gt 0 -or $extra.Count -gt 0) {
        throw "Schema $Schema has an unexpected table set (missing=$($missing.Count), extra=$($extra.Count))."
    }
}

function Test-IdentitySchemaCurrent {
    param([Parameter(Mandatory = $true)][int]$ExpectedMigrationCount)
    $historyTableCount = Invoke-MySqlRootSql -Sql "SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA='$identitySchema' AND TABLE_NAME='flyway_schema_history';"
    if ([int]$historyTableCount[0] -ne 1) {
        return $false
    }
    $state = Invoke-MySqlRootSql -Sql "SELECT COUNT(*),COALESCE(SUM(CASE WHEN success=1 THEN 1 ELSE 0 END),0),(SELECT COUNT(*) FROM $identitySchema.iam_user) FROM $identitySchema.flyway_schema_history WHERE type='SQL';"
    $parts = $state[0] -split "`t"
    return ([int]$parts[0] -eq $ExpectedMigrationCount -and [int]$parts[1] -eq $ExpectedMigrationCount -and [int]$parts[2] -gt 0)
}

function Ensure-LocalFactoryTestTenants {
    # 这些固定组织只存在于本地开发库；不进入 Flyway，避免测试资料混入生产环境。
    # Use a string array so Windows PowerShell 5.1 and PowerShell 7 parse this file identically.
    $seedFactoryTenantsSql = @(
        "INSERT INTO $identitySchema.iam_tenant"
        "    (tenant_id, tenant_code, tenant_name, tenant_type, enabled)"
        "VALUES"
        "    ('40000000-0000-0000-0000-000000000001', 'TEST-DG-FACTORY', CONVERT(0xE4B89CE88E9EE6B58BE8AF95E5B7A5E58E82 USING utf8mb4), 'FACTORY', 1),"
        "    ('40000000-0000-0000-0000-000000000002', 'TEST-HZ-FACTORY', CONVERT(0xE683A0E5B79EE6B58BE8AF95E5B7A5E58E82 USING utf8mb4), 'FACTORY', 1),"
        "    ('40000000-0000-0000-0000-000000000003', 'TEST-ZS-FACTORY', CONVERT(0xE4B8ADE5B1B1E6B58BE8AF95E5B7A5E58E82 USING utf8mb4), 'FACTORY', 1),"
        "    ('40000000-0000-0000-0000-000000000004', 'TEST-VN-FACTORY', CONVERT(0xE8B68AE58D97E6B58BE8AF95E5B7A5E58E82 USING utf8mb4), 'FACTORY', 1),"
        "    ('40000000-0000-0000-0000-000000000005', 'TEST-KH-FACTORY', CONVERT(0xE69FACE59F94E5AFA8E6B58BE8AF95E5B7A5E58E82 USING utf8mb4), 'FACTORY', 1)"
        "ON DUPLICATE KEY UPDATE"
        "    tenant_code = VALUES(tenant_code),"
        "    tenant_name = VALUES(tenant_name),"
        "    tenant_type = 'FACTORY',"
        "    enabled = 1,"
        "    updated_at = CURRENT_TIMESTAMP(6);"
    ) -join "`n"
    Invoke-MySqlRootSql -Sql $seedFactoryTenantsSql | Out-Null
}

function Assert-MinimumPrivileges {
    param(
        [Parameter(Mandatory = $true)][string]$User,
        [Parameter(Mandatory = $true)][string]$Schema
    )
    $granteeExpression = "CONCAT(0x27,'$User',0x27,0x40,0x27,'$accountHost',0x27)"
    $actual = Invoke-MySqlRootSql -Sql "SELECT PRIVILEGE_TYPE FROM information_schema.SCHEMA_PRIVILEGES WHERE GRANTEE=$granteeExpression AND TABLE_SCHEMA='$Schema' ORDER BY PRIVILEGE_TYPE;"
    $unexpected = @($actual | Where-Object { $requiredPrivileges -notcontains $_ })
    $missing = @($requiredPrivileges | Where-Object { $actual -notcontains $_ })
    $crossSchema = Invoke-MySqlRootSql -Sql "SELECT COUNT(*) FROM information_schema.SCHEMA_PRIVILEGES WHERE GRANTEE=$granteeExpression AND TABLE_SCHEMA<>'$Schema';"
    $global = Invoke-MySqlRootSql -Sql "SELECT COUNT(*) FROM information_schema.USER_PRIVILEGES WHERE GRANTEE=$granteeExpression AND PRIVILEGE_TYPE<>'USAGE';"
    $table = Invoke-MySqlRootSql -Sql "SELECT COUNT(*) FROM information_schema.TABLE_PRIVILEGES WHERE GRANTEE=$granteeExpression;"
    if ($unexpected.Count -gt 0 -or $missing.Count -gt 0 -or [int]$crossSchema[0] -ne 0 -or [int]$global[0] -ne 0 -or [int]$table[0] -ne 0) {
        throw "Account $User is not restricted to the minimum privilege set on schema $Schema."
    }
}

Assert-CommandAvailable -Name "docker"
Assert-CommandAvailable -Name "git"
Assert-CommandAvailable -Name "python"
Assert-LocalDockerContext
Assert-GitIgnored -RelativePath ".tos-local/config/backend-settings.yaml"
Assert-GitIgnored -RelativePath "tms-identity-service/.env"
Assert-LegacySettingsCanBeMigrated -Path $legacySettingsPath
if (-not (Test-Path -LiteralPath $identityEnvPath)) {
    throw "Missing ignored tms-identity-service/.env; refusing to guess bootstrap administrator credentials."
}
Assert-DotEnvHasNoSpringOverrides -Path $identityEnvPath

Write-Step "Auditing fixed local Docker boundaries"
Assert-LocalContainer -Container $mysqlContainer -ImagePrefix "mysql:8.4" -ContainerPort "3306/tcp" -ExpectedBinding "$mysqlHost`:$mysqlPort"
Assert-LocalContainer -Container $redisContainer -ImagePrefix "redis:7.4" -ContainerPort "6379/tcp" -ExpectedBinding "$redisHost`:$redisPort"
$redisPing = Get-DockerOutput -Arguments @("exec", $redisContainer, "redis-cli", "PING")
if ($redisPing.Count -ne 1 -or $redisPing[0].Trim() -ne "PONG") {
    throw "Local Redis health check failed."
}
$mysqlVersion = (Invoke-MySqlRootSql -Sql "SELECT VERSION();")[0].Trim()
if ($mysqlVersion -notmatch '^8\.4\.') {
    throw "Local MySQL must be version 8.4.x."
}

Write-Step "Auditing schemas, accounts, and existing local credentials"
$existingSchemas = Invoke-MySqlRootSql -Sql "SELECT SCHEMA_NAME FROM information_schema.SCHEMATA WHERE SCHEMA_NAME IN ('$tosSchema','$identitySchema') ORDER BY SCHEMA_NAME;"
$existingAccounts = Invoke-MySqlRootSql -Sql "SELECT CONCAT(User,'@',Host) FROM mysql.user WHERE (User='$tosUser' OR User='$identityUser') AND Host='$accountHost' ORDER BY User;"
Write-Step "Current state: schemas $($existingSchemas.Count)/2, app accounts $($existingAccounts.Count)/2"

$identityEnvironment = Read-DotEnvValues -Path $identityEnvPath
$identityUserTableCount = [int](Invoke-MySqlRootSql -Sql "SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA='$identitySchema' AND TABLE_NAME='iam_user';")[0]
$identityStoreEmpty = $true
if ($identityUserTableCount -eq 1) {
    $identityStoreEmpty = [int](Invoke-MySqlRootSql -Sql "SELECT COUNT(*) FROM $identitySchema.iam_user;")[0] -eq 0
}
Assert-IdentityPrivateConfiguration -Values $identityEnvironment -RequiresBootstrap $identityStoreEmpty
$storedIdentityPassword = if ($identityEnvironment.ContainsKey("TOS_IDENTITY_DB_PASSWORD")) { [string]$identityEnvironment["TOS_IDENTITY_DB_PASSWORD"] } else { $null }
$storedTosPassword = Read-ManagedSettingsPassword
$identityAccountExists = $existingAccounts -contains "$identityUser@$accountHost"
$tosAccountExists = $existingAccounts -contains "$tosUser@$accountHost"
$identityPassword = Get-UsablePassword -User $identityUser -Schema $identitySchema -StoredPassword $storedIdentityPassword -AccountExists $identityAccountExists
$tosPassword = Get-UsablePassword -User $tosUser -Schema $tosSchema -StoredPassword $storedTosPassword -AccountExists $tosAccountExists

Write-Step "Creating two local schemas and isolated app accounts idempotently"
$schemaSql = @"
CREATE DATABASE IF NOT EXISTS $tosSchema DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE DATABASE IF NOT EXISTS $identitySchema DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
"@
Invoke-MySqlRootSql -Sql $schemaSql | Out-Null
$accountSql = @"
CREATE USER IF NOT EXISTS '$tosUser'@'$accountHost' IDENTIFIED BY '$tosPassword';
ALTER USER '$tosUser'@'$accountHost' IDENTIFIED BY '$tosPassword';
CREATE USER IF NOT EXISTS '$identityUser'@'$accountHost' IDENTIFIED BY '$identityPassword';
ALTER USER '$identityUser'@'$accountHost' IDENTIFIED BY '$identityPassword';
REVOKE ALL PRIVILEGES, GRANT OPTION FROM '$tosUser'@'$accountHost';
REVOKE ALL PRIVILEGES, GRANT OPTION FROM '$identityUser'@'$accountHost';
GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, ALTER, INDEX, REFERENCES ON $tosSchema.* TO '$tosUser'@'$accountHost';
GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, ALTER, INDEX, REFERENCES ON $identitySchema.* TO '$identityUser'@'$accountHost';
"@
Invoke-MySqlRootSql -ContainsSecret -Sql $accountSql | Out-Null

Write-Step "Writing Git-ignored local configuration without printing passwords"
Write-LocalBackendSettings -Password $tosPassword
$identityDbUrl = "jdbc:mysql://127.0.0.1:3307/tos_identity?useUnicode=true&characterEncoding=utf8&serverTimezone=UTC&useSSL=false&allowPublicKeyRetrieval=true"
Update-DotEnvValues -Path $identityEnvPath -Updates @{
    TOS_IDENTITY_DB_URL = $identityDbUrl
    TOS_IDENTITY_DB_USERNAME = $identityUser
    TOS_IDENTITY_DB_PASSWORD = $identityPassword
    TOS_IDENTITY_REDIS_URL = "redis://127.0.0.1:6380/5"
    TOS_IDENTITY_CLOUD_DRIVE_URL = "http://localhost:15212/tos/cloudreve/"
    TOS_INSIGHT_DATASOURCE_URL = "jdbc:mysql://127.0.0.1:3307/tos?useUnicode=true&characterEncoding=utf8&serverTimezone=UTC&useSSL=false&allowPublicKeyRetrieval=true"
    TOS_INSIGHT_DATASOURCE_USERNAME = $tosUser
    TOS_INSIGHT_DATASOURCE_PASSWORD = $tosPassword
    TOS_INSIGHT_DATASOURCE_TENANTISOLATIONENABLED = "false"
}
Assert-DotEnvHasNoSpringOverrides -Path $identityEnvPath
$identityEnvironment = Read-DotEnvValues -Path $identityEnvPath
if ($identityEnvironment["TOS_IDENTITY_DB_URL"] -notmatch '^jdbc:mysql://127\.0\.0\.1:3307/tos_identity(?:\?|$)' -or
    $identityEnvironment["TOS_IDENTITY_DB_USERNAME"] -ne $identityUser -or
    [string]::IsNullOrWhiteSpace([string]$identityEnvironment["TOS_IDENTITY_DB_PASSWORD"]) -or
    $identityEnvironment["TOS_IDENTITY_REDIS_URL"] -ne "redis://127.0.0.1:6380/5") {
    throw "identity .env failed the loopback boundary check."
}

Write-Step "Running Python application DDL and local seed"
Invoke-PythonSchemaSetup
$migrationFileCount = @(Get-ChildItem -LiteralPath (Join-Path $identityRoot "src\main\resources\db\migration") -Filter "V*.sql" -File).Count
if (Test-IdentitySchemaCurrent -ExpectedMigrationCount $migrationFileCount) {
    Write-Step "Java Flyway and identity seed are already current"
}
else {
    Write-Step "Running Java Flyway and identity seed"
    Invoke-IdentityFlyway -IdentityEnvironment $identityEnvironment
}
Write-Step "Ensuring five local factory test tenants"
Ensure-LocalFactoryTestTenants

$expectedTosTables = @(
    "release_announcements",
    "tos_activity_deletion_tombstones",
    "tos_activity_files",
    "tos_activity_records",
    "tos_automation_batch_attempts",
    "tos_automation_batches",
    "tos_delay_report_import_batches",
    "tos_delay_report_mapping_profiles",
    "tos_delay_reports",
    "tos_download_retention_runs",
    "tos_download_retention_settings",
    "tos_login_accounts",
    "tos_module_templates",
    "tos_modules",
    "tos_oc_all_styles",
    "tos_oc_data_revision",
    "tos_oc_factory_capacity",
    "tos_oc_factory_directory",
    "tos_oc_factories",
    "tos_oc_import_batches",
    "tos_oc_order_status_overrides",
    "tos_oc_release_orders",
    "tos_object_cleanup_jobs",
    "tos_people",
    "tos_release_records",
    "tos_schema_migrations",
    "tos_ticket_owner_schedule_jobs",
    "tos_ticket_owner_schedules"
)
$expectedIdentityTables = @(
    "flyway_schema_history",
    "iam_audit_log",
    "iam_cloud_drive_group",
    "iam_cloud_drive_group_file",
    "iam_cloud_drive_group_folder",
    "iam_cloud_drive_group_member",
    "iam_device",
    "iam_device_challenge",
    "iam_device_pairing",
    "iam_external_identity_link",
    "iam_factory_notification_subscription",
    "iam_helper_token",
    "iam_notification_email_outbox",
    "iam_notification_event_inbox",
    "iam_notification_preference",
    "iam_permission",
    "iam_personal_notification",
    "iam_role",
    "iam_role_permission",
    "iam_session",
    "iam_tenant",
    "iam_user",
    "iam_user_device_binding",
    "iam_user_role",
    "iam_user_workspace",
    "iam_workspace"
)

Write-Step "Verifying tables, columns, indexes, Flyway, seed, and minimum privileges"
Assert-ExpectedTables -Schema $tosSchema -ExpectedTables $expectedTosTables
Assert-ExpectedTables -Schema $identitySchema -ExpectedTables $expectedIdentityTables
Assert-MinimumPrivileges -User $tosUser -Schema $tosSchema
Assert-MinimumPrivileges -User $identityUser -Schema $identitySchema
if (-not (Test-AppCredential -User $tosUser -Schema $tosSchema -Password $tosPassword) -or
    -not (Test-AppCredential -User $identityUser -Schema $identitySchema -Password $identityPassword)) {
    throw "Local application account connection check failed."
}
if (-not (Test-AppQueryDenied -User $tosUser -Schema $tosSchema -Password $tosPassword -DeniedSchema $identitySchema -DeniedTable "iam_tenant") -or
    -not (Test-AppQueryDenied -User $identityUser -Schema $identitySchema -Password $identityPassword -DeniedSchema $tosSchema -DeniedTable "tos_people")) {
    throw "Cross-schema negative permission check failed."
}

$flywaySummary = Invoke-MySqlRootSql -Sql "SELECT COUNT(*),COALESCE(SUM(CASE WHEN success=1 THEN 1 ELSE 0 END),0) FROM $identitySchema.flyway_schema_history WHERE type='SQL';"
$flywayParts = $flywaySummary[0] -split "`t"
if ([int]$flywayParts[0] -ne $migrationFileCount -or [int]$flywayParts[1] -ne $migrationFileCount) {
    throw "Flyway history does not match the Java migration files."
}

$seedSummary = Invoke-MySqlRootSql -Sql @"
SELECT
  (SELECT COUNT(*) FROM $tosSchema.tos_people),
  (SELECT COUNT(*) FROM $tosSchema.tos_modules),
  (SELECT COUNT(*) FROM $identitySchema.iam_tenant),
  (SELECT COUNT(*) FROM $identitySchema.iam_role),
  (SELECT COUNT(*) FROM $identitySchema.iam_permission),
  (SELECT COUNT(*) FROM $identitySchema.iam_user),
  (SELECT COUNT(*) FROM $identitySchema.iam_tenant
      WHERE tenant_type='FACTORY' AND enabled=1 AND tenant_code LIKE 'TEST-%-FACTORY');
"@
$seedParts = $seedSummary[0] -split "`t"
if (@($seedParts | ForEach-Object { [int]$_ } | Where-Object { $_ -le 0 }).Count -gt 0) {
    throw "Local seed validation failed."
}
if ([int]$seedParts[6] -ne 5) {
    throw "Local factory test seed must contain exactly five enabled factory tenants."
}

$schemaSummary = Invoke-MySqlRootSql -Sql @"
SELECT s.SCHEMA_NAME,
       (SELECT COUNT(*) FROM information_schema.TABLES t WHERE t.TABLE_SCHEMA=s.SCHEMA_NAME AND t.TABLE_TYPE='BASE TABLE'),
       (SELECT COUNT(*) FROM information_schema.COLUMNS c WHERE c.TABLE_SCHEMA=s.SCHEMA_NAME),
       (SELECT COUNT(DISTINCT CONCAT(x.TABLE_NAME,CHAR(0),x.INDEX_NAME)) FROM information_schema.STATISTICS x WHERE x.TABLE_SCHEMA=s.SCHEMA_NAME)
FROM information_schema.SCHEMATA s
WHERE s.SCHEMA_NAME IN ('$tosSchema','$identitySchema')
ORDER BY s.SCHEMA_NAME;
"@
foreach ($row in $schemaSummary) {
    $parts = $row -split "`t"
    if ([int]$parts[1] -le 0 -or [int]$parts[2] -le 0 -or [int]$parts[3] -le 0) {
        throw "Schema $($parts[0]) failed the table/column/index validation."
    }
    Write-Step "$($parts[0]): tables=$($parts[1]), columns=$($parts[2]), indexes=$($parts[3])"
}

if (Test-Path -LiteralPath $legacySettingsPath) {
    throw "Legacy tms-backend/config/settings.local.yaml still exists."
}
Write-Step "Complete: both schemas contain local structure and seed only; no server data was read, copied, or contacted."
