[CmdletBinding()]
param(
    [string]$RepoRoot = "",
    [ValidateSet("", "smtp", "identity", "observer", "backend")]
    [string]$InternalService = "",
    [switch]$ValidateConfigurationOnly,
    [switch]$ValidateRuntimePrerequisitesOnly,
    [switch]$UseExistingIdentity,
    [switch]$EnableRunObserver,
    [switch]$DisableRunObserver
)

$ErrorActionPreference = "Stop"
Set-StrictMode -Version Latest

if ($EnableRunObserver -and $DisableRunObserver) {
    throw "-EnableRunObserver and -DisableRunObserver cannot be used together."
}
if ($ValidateConfigurationOnly -and $ValidateRuntimePrerequisitesOnly) {
    throw "Configuration-only and runtime-prerequisite validation cannot be requested together."
}
# Run Observer is part of the normal local stack. Keep the legacy enable switch
# for existing commands, while requiring an explicit opt-out for constrained
# development environments.
$EnableRunObserver = -not $DisableRunObserver

. (Join-Path $PSScriptRoot "development-smtp.ps1")
. (Join-Path $PSScriptRoot "identity-environment.ps1")
. (Join-Path $PSScriptRoot "identity-minio.ps1")
. (Join-Path $PSScriptRoot "local-settings.ps1")
. (Join-Path $PSScriptRoot "run-observer-local.ps1")
. (Join-Path $PSScriptRoot "automation-checkpoint-key.ps1")

$script:RuntimeLogMaxBytes = 512KB
$script:RuntimeRootName = ".tos-local"
$script:ServiceDefinitions = @{
    smtp = @{ Port = 1025; Health = "smtp"; TimeoutSeconds = 15 }
    identity = @{ Port = 8080; Health = "http://127.0.0.1:8080/actuator/health/readiness"; TimeoutSeconds = 120 }
    observer = @{ Port = 8090; Health = "http://127.0.0.1:8090/healthz"; TimeoutSeconds = 60 }
    backend = @{ Port = 8000; Health = "http://127.0.0.1:8000/health"; TimeoutSeconds = 60 }
}

function Resolve-RepositoryRoot {
    param([string]$RequestedRoot)

    $candidate = if ([string]::IsNullOrWhiteSpace($RequestedRoot)) {
        Join-Path $PSScriptRoot "..\.."
    } else {
        $RequestedRoot
    }
    $resolved = [System.IO.Path]::GetFullPath($candidate)
    if (-not (Test-Path -LiteralPath (Join-Path $resolved "tms-backend\main.py") -PathType Leaf)) {
        throw "RepoRoot does not contain tms-backend/main.py."
    }
    if (-not (Test-Path -LiteralPath (Join-Path $resolved "tms-identity-service\pom.xml") -PathType Leaf)) {
        throw "RepoRoot does not contain tms-identity-service/pom.xml."
    }
    return $resolved.TrimEnd("\")
}

function Test-IsLoopbackHost {
    param([string]$HostValue)

    return $HostValue.Trim() -eq "127.0.0.1"
}

function Get-NetworkEndpoint {
    param([string]$Value)

    $trimmed = $Value.Trim()
    if ($trimmed.StartsWith("jdbc:", [System.StringComparison]::OrdinalIgnoreCase)) {
        $trimmed = $trimmed.Substring(5)
    }
    if ($trimmed -notmatch "^[a-z][a-z0-9+.-]*://") {
        $trimmed = "tcp://$trimmed"
    }
    $uri = $null
    if (-not [System.Uri]::TryCreate($trimmed, [System.UriKind]::Absolute, [ref]$uri)) {
        throw "Endpoint value is not a valid URI."
    }
    return $uri
}

function Assert-LoopbackEndpoint {
    param(
        [string]$Name,
        [string]$Value,
        [int]$ExpectedPort = 0
    )

    if ([string]::IsNullOrWhiteSpace($Value)) {
        return
    }
    try {
        $uri = Get-NetworkEndpoint -Value $Value
    } catch {
        throw "$Name must be a valid loopback endpoint."
    }
    if (-not (Test-IsLoopbackHost -HostValue $uri.Host)) {
        throw "$Name must use a loopback host."
    }
    if ($ExpectedPort -gt 0 -and $uri.Port -ne $ExpectedPort) {
        throw "$Name must use local port $ExpectedPort."
    }
}

function Read-PropertiesFile {
    param([string]$Path)
    return Read-TosIdentityEnvironment -Path $Path
}

function Read-SimpleYamlScalars {
    param([string]$Path)
    return Read-TosLocalYamlScalars -Path $Path
}

function Get-RequiredValue {
    param(
        [hashtable]$Values,
        [string]$Name
    )

    return Get-TosRequiredLocalValue -Values $Values -Name $Name
}

function Get-ConfiguredDevelopmentSmtp {
    param(
        [hashtable]$IdentityEnvironment,
        [string]$Root
    )

    $configPath = if ($IdentityEnvironment.ContainsKey("TOS_IDENTITY_DEV_SMTP_CONFIG_PATH")) {
        [string]$IdentityEnvironment["TOS_IDENTITY_DEV_SMTP_CONFIG_PATH"]
    } else {
        ""
    }
    return Get-TosDevelopmentSmtpConfiguration -ConfigPath $configPath -BaseDirectory $Root
}

function Assert-LocalConfiguration {
    param([string]$Root)

    $settingsPath = Join-Path $Root ".tos-local\config\backend-settings.yaml"
    $settings = Read-SimpleYamlScalars -Path $settingsPath
    $mysqlHost = Get-RequiredValue -Values $settings -Name "database.mysql.host"
    $mysqlPort = Get-RequiredValue -Values $settings -Name "database.mysql.port"
    $mysqlDatabase = Get-RequiredValue -Values $settings -Name "database.mysql.database"
    $mysqlUsername = Get-RequiredValue -Values $settings -Name "database.mysql.username"
    [void](Get-RequiredValue -Values $settings -Name "database.mysql.password")
    if (-not (Test-IsLoopbackHost -HostValue $mysqlHost) -or [int]$mysqlPort -ne 3307 -or $mysqlDatabase -ne "tos" -or $mysqlUsername -ne "tos_app") {
        throw "Backend MySQL must use app user tos_app and the local tos schema on 127.0.0.1:3307."
    }

    $redisUrl = Get-RequiredValue -Values $settings -Name "redis.url"
    Assert-LoopbackEndpoint -Name "redis.url" -Value $redisUrl -ExpectedPort 6380
    $queueMode = Get-RequiredValue -Values $settings -Name "queue.mode"
    if ($queueMode.ToLowerInvariant() -notin @("redis", "memory")) {
        throw "Local queue mode must be redis or memory."
    }
    if ((Get-RequiredValue -Values $settings -Name "storage.local_files.enabled").ToLowerInvariant() -ne "true") {
        throw "Local backend object storage must be enabled."
    }
    $configuredDataRoot = [System.IO.Path]::GetFullPath((Get-RequiredValue -Values $settings -Name "storage.local_files.root"))
    $expectedDataRoot = [System.IO.Path]::GetFullPath((Join-Path $Root ".tos-local\data\backend"))
    if ($configuredDataRoot -ne $expectedDataRoot) {
        throw "Local backend data root must stay under .tos-local/data/backend."
    }

    foreach ($entry in $settings.GetEnumerator()) {
        if ($entry.Key -match "(?i)(?:^|\.)(?:host|url|endpoint)$" -and -not [string]::IsNullOrWhiteSpace([string]$entry.Value)) {
            Assert-LoopbackEndpoint -Name $entry.Key -Value ([string]$entry.Value)
        }
    }

    $identity = Read-PropertiesFile -Path (Join-Path $Root "tms-identity-service\.env")
    foreach ($name in $identity.Keys) {
        if ($name -match "(?i)^(?:spring|server|management|flyway|logging)[._-]") {
            throw "Identity .env must not contain Spring override key $name."
        }
    }
    $dbUrl = Get-RequiredValue -Values $identity -Name "TOS_IDENTITY_DB_URL"
    Assert-LoopbackEndpoint -Name "TOS_IDENTITY_DB_URL" -Value $dbUrl -ExpectedPort 3307
    if ($dbUrl -notmatch "(?i)^jdbc:mysql://[^/]+/tos_identity(?:[?;]|$)") {
        throw "TOS_IDENTITY_DB_URL must use the local tos_identity schema."
    }
    if ((Get-RequiredValue -Values $identity -Name "TOS_IDENTITY_DB_USERNAME") -ne "tos_identity_app") {
        throw "TOS_IDENTITY_DB_USERNAME must use the local tos_identity_app account."
    }
    [void](Get-RequiredValue -Values $identity -Name "TOS_IDENTITY_DB_PASSWORD")
    [void](Get-TosLocalRunMonitorProxySecret -GatewaySecret (
        Get-RequiredValue -Values $identity -Name "TOS_IDENTITY_GATEWAY_SECRET"
    ))
    Assert-LoopbackEndpoint -Name "TOS_IDENTITY_REDIS_URL" -Value (Get-RequiredValue -Values $identity -Name "TOS_IDENTITY_REDIS_URL") -ExpectedPort 6380
    [void](Get-ConfiguredDevelopmentSmtp -IdentityEnvironment $identity -Root $Root)
    Assert-TosIdentityMinioConfiguration -Values $identity

    [void](Read-TosLocalProcessHistoryArchiveEnvironment -Path (
        Get-TosLocalProcessHistoryArchiveEnvironmentPath -RepoRoot $Root
    ))

    Assert-EnvironmentOverridesAreLocal -Root $Root -SettingsPath $settingsPath
}

function Assert-EnvironmentOverridesAreLocal {
    param(
        [string]$Root,
        [string]$SettingsPath
    )

    $environment = [Environment]::GetEnvironmentVariables()
    foreach ($name in $environment.Keys) {
        $nameText = [string]$name
        $value = [string]$environment[$name]
        if ($nameText -in $script:TosProcessHistoryArchiveEnvironmentNames) {
            continue
        }
        if (-not [string]::IsNullOrWhiteSpace($value) -and $nameText -match "^(?:SPRING|FLYWAY|LOGGING)_") {
            throw "$nameText must be unset for fail-closed local startup."
        }
        if (-not [string]::IsNullOrWhiteSpace($value) -and ($nameText -eq "SPRING_APPLICATION_JSON" -or $nameText -match "^SPRING_(?:CONFIG_|PROFILES_)")) {
            throw "$nameText must be unset for fail-closed local startup."
        }
        if (-not [string]::IsNullOrWhiteSpace($value) -and $nameText -match "^SPRING_(?:DATASOURCE|DATA_REDIS)_.*(?:HOST|PORT|NODES|JNDI|CONFIG)") {
            throw "$nameText is not an allowed local endpoint override."
        }
        if (-not [string]::IsNullOrWhiteSpace($value) -and $nameText -match "^(?:TOS|TMS)_.*(?:HOST|URL|URI|ENDPOINT|ORIGINS?)$") {
            if ($nameText -match "HOST$") {
                if (-not (Test-IsLoopbackHost -HostValue $value)) {
                    throw "$nameText must be unset or loopback for local startup."
                }
            } else {
                foreach ($endpoint in $value.Split(",", [System.StringSplitOptions]::RemoveEmptyEntries)) {
                    Assert-LoopbackEndpoint -Name $nameText -Value $endpoint.Trim()
                }
            }
        }
    }

    $endpointChecks = @(
        @{ Name = "TOS_IDENTITY_DB_URL"; Port = 3307 },
        @{ Name = "SPRING_DATASOURCE_URL"; Port = 3307 },
        @{ Name = "TOS_IDENTITY_REDIS_URL"; Port = 6380 },
        @{ Name = "SPRING_DATA_REDIS_URL"; Port = 6380 },
        @{ Name = "TOS_REDIS_URL"; Port = 6380 }
    )
    foreach ($check in $endpointChecks) {
        $value = [Environment]::GetEnvironmentVariable($check.Name)
        if (-not [string]::IsNullOrWhiteSpace($value)) {
            Assert-LoopbackEndpoint -Name $check.Name -Value $value -ExpectedPort $check.Port
        }
    }

    foreach ($check in @(
        @{ Name = "TOS_MYSQL_HOST"; Expected = "127.0.0.1" },
        @{ Name = "TOS_REDIS_HOST"; Expected = "127.0.0.1" },
        @{ Name = "SPRING_DATA_REDIS_HOST"; Expected = "127.0.0.1" },
        @{ Name = "SERVER_ADDRESS"; Expected = "127.0.0.1" },
        @{ Name = "TOS_IDENTITY_BIND_ADDRESS"; Expected = "127.0.0.1" }
    )) {
        $value = [Environment]::GetEnvironmentVariable($check.Name)
        if (-not [string]::IsNullOrWhiteSpace($value) -and -not (Test-IsLoopbackHost -HostValue $value)) {
            throw "$($check.Name) must be unset or loopback for local startup."
        }
    }

    foreach ($check in @(
        @{ Name = "SPRING_MAIL_HOST"; Expected = "127.0.0.1" },
        @{ Name = "SPRING_MAIL_PORT"; Expected = "1025" },
        @{ Name = "SERVER_PORT"; Expected = "8080" }
    )) {
        $value = [Environment]::GetEnvironmentVariable($check.Name)
        if (-not [string]::IsNullOrWhiteSpace($value) -and $value.Trim() -ne $check.Expected) {
            throw "$($check.Name) must be unset or use the supported local value."
        }
    }

    foreach ($check in @(
        @{ Name = "TOS_MYSQL_PORT"; Expected = "3307" },
        @{ Name = "TOS_REDIS_PORT"; Expected = "6380" },
        @{ Name = "SPRING_DATA_REDIS_PORT"; Expected = "6380" }
    )) {
        $value = [Environment]::GetEnvironmentVariable($check.Name)
        if (-not [string]::IsNullOrWhiteSpace($value) -and $value -ne $check.Expected) {
            throw "$($check.Name) must be unset or use the supported local port."
        }
    }

    foreach ($name in @("TOS_SETTINGS_FILE", "TOS_CONFIG_FILE")) {
        $value = [Environment]::GetEnvironmentVariable($name)
        if (-not [string]::IsNullOrWhiteSpace($value)) {
            $candidate = if ([System.IO.Path]::IsPathRooted($value)) { $value } else { Join-Path (Join-Path $Root "tms-backend") $value }
            if ([System.IO.Path]::GetFullPath($candidate) -ne [System.IO.Path]::GetFullPath($SettingsPath)) {
                throw "$name must be unset or point to .tos-local/config/backend-settings.yaml."
            }
        }
    }
}

function Get-BackendPython {
    param([string]$Root)

    foreach ($candidate in @(
        (Join-Path $Root "tms-backend\.venv\Scripts\python.exe"),
        (Join-Path $Root ".venv\Scripts\python.exe")
    )) {
        if (Test-Path -LiteralPath $candidate -PathType Leaf) {
            return $candidate
        }
    }
    $command = Get-Command python.exe -ErrorAction SilentlyContinue
    if ($null -eq $command) {
        throw "Python was not found; create tms-backend/.venv first."
    }
    return $command.Source
}

function Get-RunObserverPython {
    param([string]$Root)

    foreach ($candidate in @(
        (Join-Path $Root "run-observer\.venv\Scripts\python.exe"),
        (Join-Path $Root "tms-backend\.venv\Scripts\python.exe"),
        (Join-Path $Root ".venv\Scripts\python.exe")
    )) {
        if (Test-Path -LiteralPath $candidate -PathType Leaf) {
            return $candidate
        }
    }
    $command = Get-Command python.exe -ErrorAction SilentlyContinue
    if ($null -eq $command) {
        throw "Python was not found for the optional Run Observer service."
    }
    return $command.Source
}

function Assert-RunObserverLocalPrerequisites {
    param([string]$Root)

    foreach ($relativePath in @("run-observer\app\main.py", "run-observer\requirements.txt")) {
        if (-not (Test-Path -LiteralPath (Join-Path $Root $relativePath) -PathType Leaf)) {
            throw "Run Observer source is incomplete; missing $relativePath."
        }
    }
    $python = Get-RunObserverPython -Root $Root
    $dependencyOutput = @(& $python -c "import cryptography, fastapi, httpx, pydantic, pymysql, uvicorn" 2>&1)
    if ($LASTEXITCODE -ne 0) {
        throw "Run Observer Python dependencies are unavailable; install run-observer/requirements.txt into the selected local environment."
    }
}

function Remove-UnsafeChildEnvironment {
    param([System.Diagnostics.ProcessStartInfo]$StartInfo)

    # Windows PowerShell 5.1 exposes ProcessStartInfo.Environment through a lazy adapter.
    $childEnvironment = $StartInfo.Environment
    if ($null -eq $childEnvironment) {
        $childEnvironment = $StartInfo.Environment
    }
    if ($null -eq $childEnvironment) {
        throw "Unable to initialize the child process environment."
    }
    $seenEnvironmentNames = @{}
    foreach ($name in @($childEnvironment.Keys)) {
        $normalizedName = ([string]$name).ToUpperInvariant()
        if ($seenEnvironmentNames.ContainsKey($normalizedName)) {
            [void]$childEnvironment.Remove([string]$name)
        } else {
            $seenEnvironmentNames[$normalizedName] = $true
        }
    }
    $explicitNames = @(
        "ALL_PROXY", "HTTP_PROXY", "HTTPS_PROXY",
        "DOCKER_HOST", "DOCKER_CONTEXT", "DOCKER_TLS_VERIFY", "DOCKER_CERT_PATH",
        "JAVA_TOOL_OPTIONS", "_JAVA_OPTIONS", "JDK_JAVA_OPTIONS", "MAVEN_OPTS", "MAVEN_ARGS",
        "SERVER_ADDRESS", "SERVER_PORT",
        "SPRING_APPLICATION_JSON", "SPRING_CONFIG_IMPORT", "SPRING_CONFIG_LOCATION", "SPRING_CONFIG_ADDITIONAL_LOCATION", "SPRING_CONFIG_NAME", "SPRING_PROFILES_ACTIVE",
        "SPRING_DATASOURCE_URL", "SPRING_DATASOURCE_USERNAME", "SPRING_DATASOURCE_PASSWORD",
        "SPRING_DATA_REDIS_URL", "SPRING_DATA_REDIS_HOST", "SPRING_DATA_REDIS_PORT", "SPRING_DATA_REDIS_PASSWORD",
        "SPRING_MAIL_HOST", "SPRING_MAIL_PORT", "SPRING_MAIL_USERNAME", "SPRING_MAIL_PASSWORD",
        "TOS_SETTINGS_FILE", "TOS_CONFIG_FILE", "TOS_MYSQL_HOST", "TOS_MYSQL_PORT", "TOS_MYSQL_DATABASE",
        "TOS_MYSQL_USERNAME", "TOS_MYSQL_PASSWORD", "TOS_REDIS_HOST", "TOS_REDIS_PORT", "TOS_REDIS_URL", "TOS_REDIS_PASSWORD",
        "TOS_IDENTITY_DB_URL", "TOS_IDENTITY_DB_USERNAME", "TOS_IDENTITY_DB_PASSWORD", "TOS_IDENTITY_REDIS_URL"
    )
    foreach ($name in $explicitNames) {
        [void]$childEnvironment.Remove($name)
    }
    foreach ($name in @($childEnvironment.Keys)) {
        $nameText = [string]$name
        if ($nameText -match "^(?:(?:SPRING|FLYWAY|LOGGING)_|SERVER_|MANAGEMENT_)" -or $nameText -match "^(?:TOS|TMS)_") {
            [void]$childEnvironment.Remove($nameText)
        }
    }
    $childEnvironment["NO_PROXY"] = "127.0.0.1,localhost,::1"
}

function New-ServiceProcessStartInfo {
    param(
        [string]$Service,
        [string]$Root
    )

    $startInfo = New-Object System.Diagnostics.ProcessStartInfo
    $startInfo.UseShellExecute = $false
    $startInfo.CreateNoWindow = $true
    $startInfo.RedirectStandardOutput = $true
    $startInfo.RedirectStandardError = $true

    $runtimeRoot = Join-Path $Root $script:RuntimeRootName
    switch ($Service) {
        "smtp" {
            $node = Get-Command node.exe -ErrorAction Stop
            $startInfo.FileName = $node.Source
            $startInfo.WorkingDirectory = $Root
            $startInfo.Arguments = (Join-WindowsArguments @(
                (Join-Path $Root "scripts\local\local-smtp-sink.mjs"),
                "--host", "127.0.0.1",
                "--port", "1025",
                "--storage-dir", (Join-Path $runtimeRoot "mail"),
                "--max-message-bytes", "1048576",
                "--max-total-bytes", "10485760",
                "--max-messages", "50"
            ))
            Remove-UnsafeChildEnvironment -StartInfo $startInfo
        }
        "identity" {
            $maven = Get-Command mvn.cmd -ErrorAction Stop
            $startInfo.FileName = $env:ComSpec
            $startInfo.WorkingDirectory = Join-Path $Root "tms-identity-service"
            $mavenCommand = (Join-WindowsArguments @($maven.Source, "-f", (Join-Path $Root "tms-identity-service\pom.xml"), "spring-boot:run"))
            $startInfo.Arguments = "/d /s /c `"$mavenCommand`""
            Remove-UnsafeChildEnvironment -StartInfo $startInfo
            $identityEnvironment = Read-PropertiesFile -Path (Join-Path $Root "tms-identity-service\.env")
            $startInfo.Environment["SERVER_ADDRESS"] = "127.0.0.1"
            $startInfo.Environment["SERVER_PORT"] = "8080"
            $startInfo.Environment["TOS_IDENTITY_BIND_ADDRESS"] = "127.0.0.1"
            $startInfo.Environment["TOS_IDENTITY_PORT"] = "8080"
            $startInfo.Environment["TOS_IDENTITY_DB_URL"] = "jdbc:mysql://127.0.0.1:3307/tos_identity?useUnicode=true&characterEncoding=utf8&serverTimezone=UTC&useSSL=false&allowPublicKeyRetrieval=true"
            $startInfo.Environment["TOS_IDENTITY_REDIS_URL"] = "redis://127.0.0.1:6380/5"
            $startInfo.Environment["SPRING_DATASOURCE_URL"] = $startInfo.Environment["TOS_IDENTITY_DB_URL"]
            $startInfo.Environment["SPRING_DATASOURCE_USERNAME"] = Get-RequiredValue -Values $identityEnvironment -Name "TOS_IDENTITY_DB_USERNAME"
            $startInfo.Environment["SPRING_DATASOURCE_PASSWORD"] = Get-RequiredValue -Values $identityEnvironment -Name "TOS_IDENTITY_DB_PASSWORD"
            $startInfo.Environment["SPRING_DATA_REDIS_URL"] = "redis://127.0.0.1:6380/5"
            # 首页统计由 Java 直连本地 TOS 摘要库；生产环境应切换为 SELECT-only 账号。
            Set-TosInsightDatasourceChildEnvironment -RepoRoot $Root -TargetEnvironment $startInfo.Environment
            $developmentMail = Get-ConfiguredDevelopmentSmtp -IdentityEnvironment $identityEnvironment -Root $Root
            if ($null -ne $developmentMail) {
                # Java 直接从受控开发文件加载 QQ SMTP；启动器只做白名单校验，避免双重注入。
                [void]$startInfo.Environment.Remove("TOS_IDENTITY_SMTP_HOST")
                [void]$startInfo.Environment.Remove("TOS_IDENTITY_SMTP_PORT")
                [void]$startInfo.Environment.Remove("TOS_IDENTITY_SMTP_USERNAME")
                [void]$startInfo.Environment.Remove("TOS_IDENTITY_SMTP_PASSWORD")
            } else {
                $startInfo.Environment["TOS_IDENTITY_SMTP_HOST"] = "127.0.0.1"
                $startInfo.Environment["TOS_IDENTITY_SMTP_PORT"] = "1025"
                $startInfo.Environment["TOS_IDENTITY_SMTP_PROTOCOL"] = "smtp"
                $startInfo.Environment["TOS_IDENTITY_SMTP_AUTH"] = "false"
                $startInfo.Environment["TOS_IDENTITY_SMTP_STARTTLS"] = "false"
                $startInfo.Environment["TOS_IDENTITY_SMTP_STARTTLS_REQUIRED"] = "false"
                $startInfo.Environment["TOS_IDENTITY_SMTP_SSL"] = "false"
                $startInfo.Environment["TOS_IDENTITY_MAIL_FROM"] = "tos-local@example.invalid"
                $startInfo.Environment["SPRING_MAIL_HOST"] = "127.0.0.1"
                $startInfo.Environment["SPRING_MAIL_PORT"] = "1025"
            }
            $startInfo.Environment["TOS_IDENTITY_CORS_ALLOWED_ORIGINS"] = "http://127.0.0.1:5174"
            $startInfo.Environment["TOS_IDENTITY_PORTAL_URL"] = "http://127.0.0.1:5174/"
            # Keep the private Cloudreve entry instead of falling back to the frontend placeholder route.
            $startInfo.Environment["TOS_IDENTITY_CLOUD_DRIVE_URL"] = Get-RequiredValue -Values $identityEnvironment -Name "TOS_IDENTITY_CLOUD_DRIVE_URL"
            $startInfo.Environment["TOS_IDENTITY_ALLOW_INSECURE_LOOPBACK"] = "true"
            $startInfo.Environment["TOS_IDENTITY_SECURE_COOKIE"] = "false"
            $startInfo.Environment["TOS_IDENTITY_SESSION_COOKIE_NAME"] = "TOS_SESSION_DEV"
        }
        "observer" {
            if (-not $EnableRunObserver) {
                throw "The Run Observer supervisor is disabled for this local startup."
            }
            $startInfo.FileName = Get-RunObserverPython -Root $Root
            $startInfo.WorkingDirectory = $Root
            $startInfo.Arguments = (Join-WindowsArguments @(
                "-m", "uvicorn", "app.main:app",
                "--app-dir", (Join-Path $Root "run-observer"),
                "--host", "127.0.0.1", "--port", "8090", "--workers", "1"
            ))
            Remove-UnsafeChildEnvironment -StartInfo $startInfo
            $observerEnvironment = Read-TosLocalRunObserverEnvironmentFile -Path (Get-TosLocalRunObserverEnvironmentPath -RepoRoot $Root)
            Set-TosLocalRunObserverProcessEnvironment -TargetEnvironment $startInfo.Environment -Values $observerEnvironment -RepoRoot $Root
            $startInfo.Environment["PYTHONUNBUFFERED"] = "1"
        }
        "backend" {
            $startInfo.FileName = Get-BackendPython -Root $Root
            $startInfo.WorkingDirectory = Join-Path $Root "tms-backend"
            $startInfo.Arguments = "main.py"
            Remove-UnsafeChildEnvironment -StartInfo $startInfo
            $startInfo.Environment["TOS_SETTINGS_FILE"] = (Join-Path $Root ".tos-local\config\backend-settings.yaml")
            $startInfo.Environment["TOS_BACKEND_PORT"] = "8000"
            $startInfo.Environment["TOS_BACKEND_HOST"] = "127.0.0.1"
            $startInfo.Environment["TOS_MYSQL_HOST"] = "127.0.0.1"
            $startInfo.Environment["TOS_MYSQL_PORT"] = "3307"
            $startInfo.Environment["TOS_MYSQL_DATABASE"] = "tos"
            $startInfo.Environment["TOS_REDIS_HOST"] = "127.0.0.1"
            $startInfo.Environment["TOS_REDIS_PORT"] = "6380"
            $startInfo.Environment["TOS_REDIS_URL"] = "redis://127.0.0.1:6380/0"
            $startInfo.Environment["TOS_LOCAL_OBJECT_STORAGE"] = "true"
            $startInfo.Environment["TOS_LOCAL_STORAGE_DIR"] = (Join-Path $Root ".tos-local\data\backend")
            $startInfo.Environment["TMS_BACKEND_DATA_DIR"] = (Join-Path $Root ".tos-local\data\backend")
            $startInfo.Environment["TOS_CREDENTIAL_KEY_FILE"] = (Join-Path $Root ".tos-local\backend\credential.key")
            $startInfo.Environment["TOS_CREDENTIAL_KEY_REQUIRED"] = "false"
            $startInfo.Environment["TOS_AUTOMATION_CHECKPOINT_SIGNING_KEY"] = Get-OrCreate-TosLocalAutomationCheckpointSigningKey -RepoRoot $Root
            $processHistoryArchiveEnvironment = Read-TosLocalProcessHistoryArchiveEnvironment -Path (
                Get-TosLocalProcessHistoryArchiveEnvironmentPath -RepoRoot $Root
            )
            Set-TosLocalProcessHistoryArchiveEnvironment `
                -TargetEnvironment $startInfo.Environment `
                -Values $processHistoryArchiveEnvironment
            $startInfo.Environment["TOS_EXCEL_SMART_ARCHIVE_MODE"] = "local"
            $startInfo.Environment["TOS_EXCEL_SMART_ARCHIVE_BASE_URL"] = ""
            $startInfo.Environment["TOS_FASTAPI_IDENTITY_MODE"] = "local"
            $startInfo.Environment["TMS_CORS_ALLOW_ORIGINS"] = "http://127.0.0.1:5174"
            # Helper runtime bypasses browser auth and therefore validates its
            # short device token directly against the loopback Identity service.
            $identityEnvironment = Read-PropertiesFile -Path (Join-Path $Root "tms-identity-service\.env")
            $startInfo.Environment["TOS_FASTAPI_LOCAL_RUN_MONITOR_PROXY_SECRET"] = `
                Get-TosLocalRunMonitorProxySecret -GatewaySecret (
                    Get-RequiredValue -Values $identityEnvironment -Name "TOS_IDENTITY_GATEWAY_SECRET"
                )
            $startInfo.Environment["TOS_IDENTITY_INTERNAL_URL"] = "http://127.0.0.1:8080"
            $startInfo.Environment["TOS_IDENTITY_HELPER_INTROSPECTION_SECRET"] = Get-RequiredValue `
                -Values $identityEnvironment -Name "TOS_IDENTITY_HELPER_INTROSPECTION_SECRET"
            if ($EnableRunObserver) {
                $observerEnvironment = Read-TosLocalRunObserverEnvironmentFile -Path (Get-TosLocalRunObserverEnvironmentPath -RepoRoot $Root)
                Set-TosBackendRunObserverEnvironment -TargetEnvironment $startInfo.Environment -Values $observerEnvironment
            }
        }
    }
    return $startInfo
}

function Join-WindowsArguments {
    param([string[]]$Values)

    return (($Values | ForEach-Object {
        $value = [string]$_
        if ($value -notmatch '[\s"]') {
            $value
        } else {
            '"' + ($value -replace '(\\*)"', '$1$1\"' -replace '(\\+)$', '$1$1') + '"'
        }
    }) -join " ")
}

function Add-BoundedLogLine {
    param(
        [System.Collections.Generic.Queue[string]]$Lines,
        [ref]$ByteCount,
        [string]$Line
    )

    if ($Line.Length -gt 8192) {
        $Line = $Line.Substring(0, 8192) + " [truncated]"
    }
    $entry = "[$([DateTime]::UtcNow.ToString('o'))] $Line"
    $entryBytes = [System.Text.Encoding]::UTF8.GetByteCount($entry + [Environment]::NewLine)
    $Lines.Enqueue($entry)
    $ByteCount.Value += $entryBytes
    while ($ByteCount.Value -gt $script:RuntimeLogMaxBytes -and $Lines.Count -gt 1) {
        $removed = $Lines.Dequeue()
        $ByteCount.Value -= [System.Text.Encoding]::UTF8.GetByteCount($removed + [Environment]::NewLine)
    }
}

function Write-BoundedLog {
    param(
        [string]$Path,
        [System.Collections.Generic.Queue[string]]$Lines
    )

    [System.IO.File]::WriteAllLines($Path, $Lines.ToArray(), (New-Object System.Text.UTF8Encoding($false)))
}

function Invoke-ServiceSupervisor {
    param(
        [string]$Service,
        [string]$Root
    )

    $runtimeDirectory = Join-Path (Join-Path $Root $script:RuntimeRootName) "runtime"
    [void][System.IO.Directory]::CreateDirectory($runtimeDirectory)
    $stdoutPath = Join-Path $runtimeDirectory "$Service.stdout.log"
    $stderrPath = Join-Path $runtimeDirectory "$Service.stderr.log"
    $stdoutLines = New-Object 'System.Collections.Generic.Queue[string]'
    $stderrLines = New-Object 'System.Collections.Generic.Queue[string]'
    $stdoutBytes = 0
    $stderrBytes = 0
    Write-BoundedLog -Path $stdoutPath -Lines $stdoutLines
    Write-BoundedLog -Path $stderrPath -Lines $stderrLines

    $process = New-Object System.Diagnostics.Process
    $process.StartInfo = New-ServiceProcessStartInfo -Service $Service -Root $Root
    $stdoutId = "tos-local-$Service-stdout-$PID"
    $stderrId = "tos-local-$Service-stderr-$PID"
    try {
        if (-not $process.Start()) {
            throw "Unable to start $Service."
        }
        Register-ObjectEvent -InputObject $process -EventName OutputDataReceived -SourceIdentifier $stdoutId | Out-Null
        Register-ObjectEvent -InputObject $process -EventName ErrorDataReceived -SourceIdentifier $stderrId | Out-Null
        $process.BeginOutputReadLine()
        $process.BeginErrorReadLine()
        $stdoutEnded = $false
        $stderrEnded = $false
        while (-not $process.HasExited -or -not $stdoutEnded -or -not $stderrEnded) {
            $stdoutDirty = $false
            $stderrDirty = $false
            foreach ($event in @(Get-Event -SourceIdentifier $stdoutId -ErrorAction SilentlyContinue)) {
                if ($null -eq $event.SourceEventArgs.Data) { $stdoutEnded = $true } else {
                    Add-BoundedLogLine -Lines $stdoutLines -ByteCount ([ref]$stdoutBytes) -Line $event.SourceEventArgs.Data
                    $stdoutDirty = $true
                }
                Remove-Event -EventIdentifier $event.EventIdentifier
            }
            foreach ($event in @(Get-Event -SourceIdentifier $stderrId -ErrorAction SilentlyContinue)) {
                if ($null -eq $event.SourceEventArgs.Data) { $stderrEnded = $true } else {
                    Add-BoundedLogLine -Lines $stderrLines -ByteCount ([ref]$stderrBytes) -Line $event.SourceEventArgs.Data
                    $stderrDirty = $true
                }
                Remove-Event -EventIdentifier $event.EventIdentifier
            }
            if ($stdoutDirty) { Write-BoundedLog -Path $stdoutPath -Lines $stdoutLines }
            if ($stderrDirty) { Write-BoundedLog -Path $stderrPath -Lines $stderrLines }
            Start-Sleep -Milliseconds 100
        }
        $process.WaitForExit()
        exit $process.ExitCode
    } finally {
        Unregister-Event -SourceIdentifier $stdoutId -ErrorAction SilentlyContinue
        Unregister-Event -SourceIdentifier $stderrId -ErrorAction SilentlyContinue
        $process.Dispose()
    }
}

function Get-PortListener {
    param([int]$Port)

    $connections = @(Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue)
    if ($connections.Count -eq 0) {
        $netstatPath = Join-Path $env:SystemRoot "System32\netstat.exe"
        foreach ($line in @(& $netstatPath -ano -p TCP 2>$null)) {
            if ($line -match "^\s*TCP\s+(\S+):$Port\s+\S+\s+LISTENING\s+(\d+)\s*$") {
                $connections += [PSCustomObject]@{
                    LocalAddress = $matches[1].Trim("[").Trim("]")
                    OwningProcess = [int]$matches[2]
                }
            }
        }
    }
    if ($connections.Count -eq 0) {
        return $null
    }
    $processIds = @($connections | ForEach-Object { [int]$_.OwningProcess } | Sort-Object -Unique)
    if ($processIds.Count -ne 1 -or @($connections | Where-Object { $_.LocalAddress -ne "127.0.0.1" }).Count -gt 0) {
        throw "Port $Port is not exclusively bound to 127.0.0.1."
    }
    return [PSCustomObject]@{ Pid = $processIds[0]; Addresses = @($connections.LocalAddress) }
}

function Test-OwnedListener {
    param(
        [string]$Service,
        [int]$Port,
        [int]$ProcessId,
        [string]$Root
    )

    $pidPath = Join-Path (Join-Path (Join-Path $Root $script:RuntimeRootName) "runtime") "$Service.pid.json"
    if (-not (Test-Path -LiteralPath $pidPath -PathType Leaf)) {
        return $false
    }
    try {
        $record = [System.IO.File]::ReadAllText($pidPath, [System.Text.Encoding]::UTF8) | ConvertFrom-Json
        if ([int]$record.pid -ne $ProcessId -or [int]$record.port -ne $Port -or [string]$record.service -ne $Service) {
            return $false
        }
        if ([System.IO.Path]::GetFullPath([string]$record.repoRoot) -ne $Root) {
            return $false
        }
        $runningProcess = Get-Process -Id $ProcessId -ErrorAction SilentlyContinue
        if ($null -eq $runningProcess -or [string]::IsNullOrWhiteSpace([string]$record.processStartTimeUtc)) {
            return $false
        }
        $recordedStart = [DateTime]::Parse([string]$record.processStartTimeUtc).ToUniversalTime()
        if ([Math]::Abs(($runningProcess.StartTime.ToUniversalTime() - $recordedStart).TotalSeconds) -gt 2) {
            return $false
        }
        $expectedName = switch ($Service) {
            "smtp" { "node" }
            "identity" { "java" }
            "observer" { "python" }
            "backend" { "python" }
        }
        if ($runningProcess.ProcessName -ne $expectedName) {
            return $false
        }
        $process = Get-CimInstance Win32_Process -Filter "ProcessId=$ProcessId" -ErrorAction SilentlyContinue
        if ($null -eq $process) {
            return $true
        }
        $name = [string]$process.Name
        $commandLine = [string]$process.CommandLine
        switch ($Service) {
            "smtp" { return $name -match "(?i)^node(?:\.exe)?$" -and $commandLine -like "*local-smtp-sink.mjs*" }
            "identity" { return $name -match "(?i)^java(?:\.exe)?$" -and $commandLine -like "*com.luenthai.tos.identity.TosIdentityApplication*" }
            "observer" { return $name -match "(?i)^python(?:\.exe)?$" -and $commandLine -match "(?i)-m\s+uvicorn\s+app\.main:app" -and $commandLine -like "*run-observer*" }
            "backend" { return $name -match "(?i)^python(?:\.exe)?$" -and $commandLine -match "(?i)(?:^|[\\/\s])main\.py(?:\s|$)" }
        }
    } catch {
        return $false
    }
    return $false
}

function Test-ExistingIdentityListener {
    param(
        [int]$ProcessId,
        [string]$Root
    )

    $runningProcess = Get-Process -Id $ProcessId -ErrorAction SilentlyContinue
    if ($null -eq $runningProcess -or $runningProcess.ProcessName -ne "java") {
        return $false
    }
    $process = Get-CimInstance Win32_Process -Filter "ProcessId=$ProcessId" -ErrorAction SilentlyContinue
    if ($null -eq $process -or [string]::IsNullOrWhiteSpace([string]$process.CommandLine)) {
        return $false
    }

    $commandLine = ([string]$process.CommandLine).Replace("/", "\")
    $mainClassMatch = $commandLine -like "*com.luenthai.tos.identity.TosIdentityApplication*"
    $moduleTarget = [System.IO.Path]::GetFullPath((Join-Path $Root "tms-identity-service\target")).TrimEnd("\").ToLowerInvariant()
    $moduleJarMatch = $commandLine.ToLowerInvariant().Contains($moduleTarget) -and $commandLine -match "(?i)\s-jar\s+.*tms-identity-service-[^\s`"]+\.jar(?:`"|\s|$)"
    if (-not $mainClassMatch -and -not $moduleJarMatch) {
        return $false
    }

    if (-not (Test-ServiceHealth -Service "identity")) {
        return $false
    }
    try {
        $response = Invoke-WebRequest -UseBasicParsing -Uri "http://127.0.0.1:8080/api/v1/auth/capabilities" -TimeoutSec 2
        if ($response.StatusCode -ne 200) {
            return $false
        }
        $payload = (Get-WebResponseText -Response $response) | ConvertFrom-Json
        $registration = $payload.PSObject.Properties["registrationEnabled"]
        $passwordReset = $payload.PSObject.Properties["passwordResetEnabled"]
        return $null -ne $registration -and $registration.Value -is [bool] -and $null -ne $passwordReset -and $passwordReset.Value -is [bool]
    } catch {
        return $false
    }
}

function Assert-ServicePortsAvailableOrOwned {
    param(
        [string]$Root,
        [switch]$AllowExistingIdentity,
        [switch]$UseLocalSmtpSink,
        [switch]$IncludeRunObserver
    )

    $states = @{}
    $services = @()
    if ($UseLocalSmtpSink) { $services += "smtp" }
    $services += "identity"
    if ($IncludeRunObserver) { $services += "observer" }
    $services += "backend"
    foreach ($service in $services) {
        $port = [int]$script:ServiceDefinitions[$service].Port
        $listener = Get-PortListener -Port $port
        if ($service -eq "identity" -and $AllowExistingIdentity) {
            if ($null -eq $listener) {
                throw "-UseExistingIdentity requires a healthy identity listener on 127.0.0.1:8080."
            }
            if (-not (Test-ExistingIdentityListener -ProcessId $listener.Pid -Root $Root)) {
                throw "Port 8080 does not expose an approved local TosIdentityApplication process."
            }
            $states[$service] = "external"
            continue
        }
        if ($null -eq $listener) {
            $states[$service] = "free"
            continue
        }
        if (-not (Test-OwnedListener -Service $service -Port $port -ProcessId $listener.Pid -Root $Root)) {
            throw "Port $port is occupied by a process not owned by this local launcher (PID $($listener.Pid))."
        }
        if ($service -eq "backend" -and $IncludeRunObserver) {
            $recordPath = Join-Path $Root ".tos-local\runtime\backend.pid.json"
            $record = [System.IO.File]::ReadAllText($recordPath, [System.Text.Encoding]::UTF8) | ConvertFrom-Json
            $observerMode = $record.PSObject.Properties["runObserverEnabled"]
            if ($null -eq $observerMode -or $observerMode.Value -ne $true) {
                throw "The launcher-owned backend is running without Run Observer; stop it before restarting the local stack."
            }
        }
        $states[$service] = "owned"
    }
    return $states
}

function Test-TcpDependency {
    param(
        [int]$Port,
        [string]$Name
    )

    $client = New-Object System.Net.Sockets.TcpClient
    try {
        $task = $client.ConnectAsync("127.0.0.1", $Port)
        if (-not $task.Wait(2000) -or -not $client.Connected) {
            throw "$Name is not reachable on loopback port $Port."
        }
    } catch {
        throw "$Name is not reachable on loopback port $Port."
    } finally {
        $client.Dispose()
    }
}

function Get-WebResponseText {
    param($Response)

    if ($Response.Content -is [byte[]]) {
        return [System.Text.Encoding]::UTF8.GetString([byte[]]$Response.Content)
    }
    return [string]$Response.Content
}

function Start-HiddenSupervisor {
    param(
        [string]$Service,
        [string]$Root,
        [switch]$WithRunObserver
    )

    $argumentValues = @(
        "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", $PSCommandPath,
        "-InternalService", $Service, "-RepoRoot", $Root
    )
    if ($WithRunObserver) {
        $argumentValues += "-EnableRunObserver"
    }
    $arguments = Join-WindowsArguments $argumentValues
    $startInfo = New-Object System.Diagnostics.ProcessStartInfo
    $startInfo.FileName = (Get-Command powershell.exe -ErrorAction Stop).Source
    $startInfo.Arguments = $arguments
    # ShellExecute + Hidden detaches the long-lived supervisor from the caller's
    # stdout/stderr handles, so CLI callers can return after readiness succeeds.
    $startInfo.UseShellExecute = $true
    $startInfo.WindowStyle = [System.Diagnostics.ProcessWindowStyle]::Hidden
    $process = New-Object System.Diagnostics.Process
    $process.StartInfo = $startInfo
    if (-not $process.Start()) {
        throw "Unable to start hidden supervisor for $Service."
    }
    return $process
}

function Test-ServiceHealth {
    param([string]$Service)

    if ($Service -eq "smtp") {
        $client = New-Object System.Net.Sockets.TcpClient
        try {
            $task = $client.ConnectAsync("127.0.0.1", 1025)
            if (-not $task.Wait(1000) -or -not $client.Connected) { return $false }
            $client.ReceiveTimeout = 1000
            $reader = New-Object System.IO.StreamReader($client.GetStream(), [System.Text.Encoding]::ASCII)
            return ([string]$reader.ReadLine()).StartsWith("220 ")
        } catch { return $false } finally { $client.Dispose() }
    }
    try {
        $response = Invoke-WebRequest -UseBasicParsing -Uri $script:ServiceDefinitions[$Service].Health -TimeoutSec 2
        if ($response.StatusCode -ne 200) { return $false }
        $content = Get-WebResponseText -Response $response
        if ($Service -eq "identity") { return $content -match '"status"\s*:\s*"UP"' }
        if ($Service -eq "observer") { return $content -match '"ready"\s*:\s*true' }
        return $content -match '"status"\s*:\s*"ok"'
    } catch {
        return $false
    }
}

function Wait-ServiceReady {
    param(
        [string]$Service,
        [string]$Root,
        [System.Diagnostics.Process]$Supervisor = $null
    )

    $definition = $script:ServiceDefinitions[$Service]
    $deadline = [DateTime]::UtcNow.AddSeconds([int]$definition.TimeoutSeconds)
    do {
        if ($null -ne $Supervisor) {
            $Supervisor.Refresh()
            if ($Supervisor.HasExited) {
                throw "$Service supervisor exited before readiness; inspect its bounded local log."
            }
        }
        if (Test-ServiceHealth -Service $Service) {
            $listener = Get-PortListener -Port ([int]$definition.Port)
            if ($null -eq $listener) { Start-Sleep -Milliseconds 250; continue }
            return $listener.Pid
        }
        Start-Sleep -Milliseconds 500
    } while ([DateTime]::UtcNow -lt $deadline)
    throw "$Service did not become ready within $($definition.TimeoutSeconds) seconds; inspect its bounded local log."
}

function Write-SupervisorPidRecord {
    param(
        [string]$Service,
        [System.Diagnostics.Process]$Supervisor,
        [string]$Root
    )

    $runtimeDirectory = Join-Path $Root ".tos-local\runtime"
    [void][System.IO.Directory]::CreateDirectory($runtimeDirectory)
    $record = [PSCustomObject]@{
        service = $Service
        supervisorPid = [int]$Supervisor.Id
        repoRoot = $Root
        processStartTimeUtc = $Supervisor.StartTime.ToUniversalTime().ToString("o")
        recordedAtUtc = [DateTime]::UtcNow.ToString("o")
    }
    $json = $record | ConvertTo-Json -Depth 2 -Compress
    [System.IO.File]::WriteAllText((Join-Path $runtimeDirectory "$Service.supervisor.json"), $json, (New-Object System.Text.UTF8Encoding($false)))
}

function Stop-NewlyStartedLocalService {
    param(
        [string]$Service,
        [System.Diagnostics.Process]$Supervisor,
        [string]$Root
    )

    $stopScript = Join-Path $PSScriptRoot "stop-owned-local-service.ps1"
    $supervisorStartTimeUtc = $Supervisor.StartTime.ToUniversalTime().ToString("o")
    & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $stopScript -Service $Service -RepoRoot $Root -RollbackSupervisorPid $Supervisor.Id -RollbackSupervisorStartTimeUtc $supervisorStartTimeUtc
    if ($LASTEXITCODE -ne 0) {
        Write-Warning "Rollback could not stop launcher-owned $Service; inspect its ownership records before retrying."
    }
}

function Write-ServicePidRecord {
    param(
        [string]$Service,
        [int]$ProcessId,
        [int]$SupervisorPid,
        [string]$Root,
        [switch]$RunObserverEnabled
    )

    $runtimeDirectory = Join-Path (Join-Path $Root $script:RuntimeRootName) "runtime"
    [void][System.IO.Directory]::CreateDirectory($runtimeDirectory)
    $record = [PSCustomObject]@{
        service = $Service
        pid = $ProcessId
        supervisorPid = $SupervisorPid
        port = [int]$script:ServiceDefinitions[$Service].Port
        repoRoot = $Root
        runObserverEnabled = [bool]$RunObserverEnabled
        processStartTimeUtc = (Get-Process -Id $ProcessId -ErrorAction Stop).StartTime.ToUniversalTime().ToString("o")
        recordedAtUtc = [DateTime]::UtcNow.ToString("o")
    }
    $json = $record | ConvertTo-Json -Depth 2 -Compress
    [System.IO.File]::WriteAllText((Join-Path $runtimeDirectory "$Service.pid.json"), $json, (New-Object System.Text.UTF8Encoding($false)))
}

function Invoke-LocalServiceStart {
    param([string]$Root)

    Assert-LocalConfiguration -Root $Root
    $processHistoryArchiveEnvironment = Read-TosLocalProcessHistoryArchiveEnvironment -Path (
        Get-TosLocalProcessHistoryArchiveEnvironmentPath -RepoRoot $Root
    )
    $processHistoryArchiveMode = Get-TosLocalProcessHistoryArchiveModeLabel -Values $processHistoryArchiveEnvironment
    $identityEnvironment = Read-PropertiesFile -Path (Join-Path $Root "tms-identity-service\.env")
    $useLocalSmtpSink = $null -eq (Get-ConfiguredDevelopmentSmtp -IdentityEnvironment $identityEnvironment -Root $Root)
    if ($EnableRunObserver) {
        Assert-RunObserverLocalPrerequisites -Root $Root
        $observerEnvironmentPath = Get-TosLocalRunObserverEnvironmentPath -RepoRoot $Root
        if (Test-Path -LiteralPath $observerEnvironmentPath -PathType Leaf) {
            [void](Read-TosLocalRunObserverEnvironmentFile -Path $observerEnvironmentPath)
        }
    }
    if ($ValidateConfigurationOnly) {
        $observerDescription = if ($EnableRunObserver) { " Optional Run Observer prerequisites also passed." } else { "" }
        Write-Output "Local configuration validation passed; no services were started. Process history archive mode: $processHistoryArchiveMode.$observerDescription"
        return
    }

    Ensure-TosLocalIdentityMinio -EnvironmentPath (Join-Path $Root "tms-identity-service\.env")

    if ($useLocalSmtpSink) {
        [void](Get-Command node.exe -ErrorAction Stop)
    }
    if (-not $UseExistingIdentity) {
        [void](Get-Command mvn.cmd -ErrorAction Stop)
    }
    [void](Get-BackendPython -Root $Root)
    Test-TcpDependency -Port 3307 -Name "Local MySQL"
    Test-TcpDependency -Port 6380 -Name "Local Redis"
    if ($ValidateRuntimePrerequisitesOnly) {
        Write-Output "Local runtime prerequisite validation passed; no application services were started."
        return
    }
    $states = Assert-ServicePortsAvailableOrOwned -Root $Root -AllowExistingIdentity:$UseExistingIdentity -UseLocalSmtpSink:$useLocalSmtpSink -IncludeRunObserver:$EnableRunObserver
    if ($EnableRunObserver) {
        if ($states.observer -eq "owned" -and -not (Test-Path -LiteralPath (Get-TosLocalRunObserverEnvironmentPath -RepoRoot $Root) -PathType Leaf)) {
            throw "The launcher-owned Run Observer has no private environment file; stop it before recreating local configuration."
        }
        [void](Initialize-TosLocalRunObserver -RepoRoot $Root)
    }

    $supervisors = @{}
    $serviceOrder = @()
    if ($useLocalSmtpSink) { $serviceOrder += "smtp" }
    $serviceOrder += "identity"
    if ($EnableRunObserver) { $serviceOrder += "observer" }
    $serviceOrder += "backend"
    try {
        foreach ($service in $serviceOrder) {
            if ($states[$service] -eq "free") {
                $supervisors[$service] = Start-HiddenSupervisor -Service $service -Root $Root -WithRunObserver:$EnableRunObserver
                Write-SupervisorPidRecord -Service $service -Supervisor $supervisors[$service] -Root $Root
                $servicePid = Wait-ServiceReady -Service $service -Root $Root -Supervisor $supervisors[$service]
                Write-ServicePidRecord -Service $service -ProcessId $servicePid -SupervisorPid $supervisors[$service].Id -Root $Root -RunObserverEnabled:$EnableRunObserver
            } else {
                [void](Wait-ServiceReady -Service $service -Root $Root)
            }
        }
    } catch {
        $startedServices = @($serviceOrder | Where-Object { $supervisors.ContainsKey($_) })
        [array]::Reverse($startedServices)
        foreach ($startedService in $startedServices) {
            Stop-NewlyStartedLocalService -Service $startedService -Supervisor $supervisors[$startedService] -Root $Root
        }
        throw
    }

    $smtpDescription = if ($useLocalSmtpSink) { "local SMTP sink 127.0.0.1:1025" } else { "private QQ SMTP development source" }
    $observerDescription = if ($EnableRunObserver) { ", Run Observer http://127.0.0.1:8090" } else { "" }
    Write-Output "Local services are ready: $smtpDescription, identity http://127.0.0.1:8080$observerDescription, backend http://127.0.0.1:8000. Process history archive mode: $processHistoryArchiveMode."
    if ($states.identity -eq "external") {
        Write-Output "Identity is the validated external IntelliJ/JAR process and was not recorded as launcher-owned."
    }
    Write-Output "Bounded logs and PID records are under .tos-local/."
    if ($useLocalSmtpSink) {
        Write-Output "Recent messages captured by the local SMTP sink are under .tos-local/mail/."
    }
}

$resolvedRoot = Resolve-RepositoryRoot -RequestedRoot $RepoRoot
if (-not [string]::IsNullOrWhiteSpace($InternalService)) {
    # Internal supervisors can also be invoked directly, so they must repeat the
    # same fail-closed configuration boundary instead of trusting their parent.
    Assert-LocalConfiguration -Root $resolvedRoot
    Invoke-ServiceSupervisor -Service $InternalService -Root $resolvedRoot
    exit 0
}

Invoke-LocalServiceStart -Root $resolvedRoot
