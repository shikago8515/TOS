[CmdletBinding()]
param([string]$RepoRoot = "")

$ErrorActionPreference = "Stop"
Set-StrictMode -Version Latest

. (Join-Path $PSScriptRoot "development-smtp.ps1")
. (Join-Path $PSScriptRoot "identity-environment.ps1")
. (Join-Path $PSScriptRoot "identity-minio.ps1")
. (Join-Path $PSScriptRoot "local-settings.ps1")

$rootCandidate = if ([string]::IsNullOrWhiteSpace($RepoRoot)) {
    Join-Path $PSScriptRoot "..\.."
} else {
    $RepoRoot
}
$resolvedRoot = [System.IO.Path]::GetFullPath($rootCandidate).TrimEnd("\")
$identityRoot = Join-Path $resolvedRoot "tms-identity-service"
$identityEnvironmentPath = Join-Path $identityRoot ".env"
if (-not (Test-Path -LiteralPath (Join-Path $identityRoot "pom.xml") -PathType Leaf) -or
    -not (Test-Path -LiteralPath $identityEnvironmentPath -PathType Leaf)) {
    throw "TOS identity module or its private .env file is missing."
}

$identityEnvironment = Read-TosIdentityEnvironment -Path $identityEnvironmentPath
Assert-TosIdentityMinioConfiguration -Values $identityEnvironment
Ensure-TosLocalIdentityMinio -EnvironmentPath $identityEnvironmentPath

# 单独启动身份服务时也必须注入首页 Java 数据源，避免数据库密码回退为空值。
Set-TosInsightDatasourceProcessEnvironment -RepoRoot $resolvedRoot
Write-Output "Configured the Java homepage datasource from private local settings."

$developmentMailPath = if ($identityEnvironment.ContainsKey("TOS_IDENTITY_DEV_SMTP_CONFIG_PATH")) {
    [string]$identityEnvironment["TOS_IDENTITY_DEV_SMTP_CONFIG_PATH"]
} else {
    ""
}
$developmentMail = Get-TosDevelopmentSmtpConfiguration -ConfigPath $developmentMailPath -BaseDirectory $resolvedRoot
if ($null -ne $developmentMail) {
    # Java 的专用 EnvironmentPostProcessor 直接读取同一私有文件；此处只校验，
    # 避免同时写入 TOS_IDENTITY_SMTP_* 后触发重复来源的安全边界拒绝。
    Write-Output "Validated the configured private QQ SMTP source for this development process."
}

$maven = Get-Command mvn.cmd -ErrorAction Stop
& $maven.Source -f (Join-Path $identityRoot "pom.xml") spring-boot:run
exit $LASTEXITCODE
