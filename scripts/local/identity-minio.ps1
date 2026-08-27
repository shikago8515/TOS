Set-StrictMode -Version Latest

. (Join-Path $PSScriptRoot "identity-environment.ps1")

$script:IdentityMinioApiPort = 19010
$script:IdentityMinioConsolePort = 19011
$script:IdentityMinioImage = "minio/minio:latest"
$script:IdentityMinioProject = "tos-identity-local"

function Get-TosIdentityMinioConfiguration {
    [CmdletBinding()]
    param([Parameter(Mandatory = $true)][hashtable]$Values)

    $endpoint = Get-TosIdentityEnvironmentValue -Values $Values -Name "TOS_IDENTITY_MINIO_ENDPOINT" -Required
    $accessKey = Get-TosIdentityEnvironmentValue -Values $Values -Name "TOS_IDENTITY_MINIO_ACCESS_KEY" -Required
    $secretKey = Get-TosIdentityEnvironmentValue -Values $Values -Name "TOS_IDENTITY_MINIO_SECRET_KEY" -Required
    $bucket = Get-TosIdentityEnvironmentValue -Values $Values -Name "TOS_IDENTITY_MINIO_AVATAR_BUCKET" -Required
    $createBucketValue = Get-TosIdentityEnvironmentValue -Values $Values -Name "TOS_IDENTITY_MINIO_CREATE_BUCKET" -DefaultValue "false"
    $managedValue = Get-TosIdentityEnvironmentValue -Values $Values -Name "TOS_IDENTITY_MINIO_MANAGED_LOCAL" -DefaultValue "true"

    $uri = $null
    if (-not [System.Uri]::TryCreate($endpoint, [System.UriKind]::Absolute, [ref]$uri)) {
        throw "TOS_IDENTITY_MINIO_ENDPOINT must be an absolute HTTP(S) URI."
    }
    if ($uri.Scheme -notin @("http", "https") -or -not [string]::IsNullOrWhiteSpace($uri.UserInfo)) {
        throw "TOS_IDENTITY_MINIO_ENDPOINT must be an HTTP(S) URI without embedded credentials."
    }
    if ($uri.AbsolutePath -ne "/" -or -not [string]::IsNullOrWhiteSpace($uri.Query) -or -not [string]::IsNullOrWhiteSpace($uri.Fragment)) {
        throw "TOS_IDENTITY_MINIO_ENDPOINT must not contain a path, query or fragment."
    }
    if ($accessKey.Length -lt 3 -or $secretKey.Length -lt 8) {
        throw "The local identity MinIO credentials do not satisfy MinIO's minimum length requirements."
    }
    if ($bucket -notmatch "^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$") {
        throw "TOS_IDENTITY_MINIO_AVATAR_BUCKET must be a valid private S3 bucket name."
    }

    $createBucket = ConvertTo-TosIdentityBoolean -Name "TOS_IDENTITY_MINIO_CREATE_BUCKET" -Value $createBucketValue
    $managedRequested = ConvertTo-TosIdentityBoolean -Name "TOS_IDENTITY_MINIO_MANAGED_LOCAL" -Value $managedValue
    $loopback = $uri.Host -in @("127.0.0.1", "localhost", "::1")
    $managedLocal = $loopback -and $managedRequested
    if ($managedLocal) {
        if ($uri.Scheme -ne "http" -or $uri.Host -ne "127.0.0.1" -or $uri.Port -ne $script:IdentityMinioApiPort) {
            throw "Managed local identity MinIO must use http://127.0.0.1:$($script:IdentityMinioApiPort)."
        }
        if (-not $createBucket) {
            throw "Managed local identity MinIO requires TOS_IDENTITY_MINIO_CREATE_BUCKET=true."
        }
    }

    return [PSCustomObject]@{
        Uri = $uri
        Bucket = $bucket
        CreateBucket = $createBucket
        ManagedLocal = $managedLocal
    }
}

function Assert-TosIdentityMinioConfiguration {
    [CmdletBinding()]
    param([Parameter(Mandatory = $true)][hashtable]$Values)

    [void](Get-TosIdentityMinioConfiguration -Values $Values)
}

function Ensure-TosLocalIdentityMinio {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)][string]$EnvironmentPath,
        [int]$TimeoutSeconds = 30
    )

    $resolvedEnvironmentPath = [System.IO.Path]::GetFullPath($EnvironmentPath)
    $values = Read-TosIdentityEnvironment -Path $resolvedEnvironmentPath
    $configuration = Get-TosIdentityMinioConfiguration -Values $values
    if (-not $configuration.ManagedLocal) {
        Write-Output "Identity MinIO uses an externally managed endpoint; local container startup was skipped."
        return
    }

    $docker = Get-Command docker.exe -ErrorAction Stop
    $previousErrorAction = $ErrorActionPreference
    try {
        # Windows PowerShell 5.1 会先把原生 stderr 转成 ErrorRecord；
        # 镜像探测失败属于预期分支，应统一由下方脱敏错误处理。
        $ErrorActionPreference = "Continue"
        & $docker.Source compose version 2>$null | Out-Null
        $composeExitCode = $LASTEXITCODE
        & $docker.Source image inspect $script:IdentityMinioImage 2>$null | Out-Null
        $imageInspectExitCode = $LASTEXITCODE
    }
    finally {
        $ErrorActionPreference = $previousErrorAction
    }
    if ($composeExitCode -ne 0) {
        throw "Docker Compose is required to start the local identity MinIO."
    }
    if ($imageInspectExitCode -ne 0) {
        throw "The local MinIO image is not installed. Pull minio/minio:latest once, then retry."
    }

    $composePath = Join-Path $PSScriptRoot "identity-minio.compose.yml"
    & $docker.Source compose `
        --project-name $script:IdentityMinioProject `
        --env-file $resolvedEnvironmentPath `
        --file $composePath `
        up --detach --pull never | Out-Null
    if ($LASTEXITCODE -ne 0) {
        throw "Unable to start the dedicated local identity MinIO container."
    }

    $deadline = [DateTime]::UtcNow.AddSeconds([Math]::Max(5, $TimeoutSeconds))
    do {
        try {
            $response = Invoke-WebRequest -UseBasicParsing -Uri "http://127.0.0.1:$($script:IdentityMinioApiPort)/minio/health/live" -TimeoutSec 2
            if ($response.StatusCode -eq 200) {
                Write-Output "Dedicated identity MinIO is ready on 127.0.0.1:$($script:IdentityMinioApiPort)."
                return
            }
        } catch {
            # MinIO initializes asynchronously; retry only until the bounded deadline.
        }
        Start-Sleep -Milliseconds 250
    } while ([DateTime]::UtcNow -lt $deadline)

    throw "Dedicated local identity MinIO did not become healthy within $TimeoutSeconds seconds."
}

function ConvertTo-TosIdentityBoolean {
    param(
        [Parameter(Mandatory = $true)][string]$Name,
        [Parameter(Mandatory = $true)][string]$Value
    )

    switch ($Value.Trim().ToLowerInvariant()) {
        "true" { return $true }
        "false" { return $false }
        default { throw "$Name must be true or false." }
    }
}
