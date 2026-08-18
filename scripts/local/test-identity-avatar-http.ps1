[CmdletBinding()]
param(
    [string]$RepoRoot = "",
    [string]$IdentityBaseUrl = "http://127.0.0.1:8080",
    [System.Management.Automation.PSCredential]$Credential
)

$ErrorActionPreference = "Stop"
Set-StrictMode -Version Latest

. (Join-Path $PSScriptRoot "identity-environment.ps1")

$rootCandidate = if ([string]::IsNullOrWhiteSpace($RepoRoot)) {
    Join-Path $PSScriptRoot "..\.."
} else {
    $RepoRoot
}
$resolvedRoot = [System.IO.Path]::GetFullPath($rootCandidate).TrimEnd("\")
$environmentPath = Join-Path $resolvedRoot "tms-identity-service\.env"
$identityEnvironment = Read-TosIdentityEnvironment -Path $environmentPath
$usingBootstrapCredential = $null -eq $Credential
if ($usingBootstrapCredential) {
    # Bootstrap credentials seed an empty database only. They intentionally stop matching
    # after the administrator changes the password, so callers can supply a secure credential.
    $username = Get-TosIdentityEnvironmentValue `
        -Values $identityEnvironment -Name "TOS_IDENTITY_BOOTSTRAP_USERNAME" -Required
    $password = Get-TosIdentityEnvironmentValue `
        -Values $identityEnvironment -Name "TOS_IDENTITY_BOOTSTRAP_PASSWORD" -Required
} else {
    $username = $Credential.UserName
    $password = $Credential.GetNetworkCredential().Password
    if ([string]::IsNullOrWhiteSpace($username) -or [string]::IsNullOrWhiteSpace($password)) {
        throw "The supplied smoke-test credential must contain a username and password."
    }
}

$baseUri = $null
if (-not [System.Uri]::TryCreate($IdentityBaseUrl, [System.UriKind]::Absolute, [ref]$baseUri) -or
    $baseUri.Scheme -ne "http" -or $baseUri.Host -ne "127.0.0.1" -or $baseUri.Port -ne 8080) {
    throw "The local avatar HTTP smoke test only accepts http://127.0.0.1:8080."
}
$normalizedBaseUrl = $baseUri.AbsoluteUri.TrimEnd("/")

Add-Type -AssemblyName System.Net.Http
$handler = [System.Net.Http.HttpClientHandler]::new()
$handler.UseCookies = $true
$handler.CookieContainer = [System.Net.CookieContainer]::new()
$client = [System.Net.Http.HttpClient]::new($handler)
$client.Timeout = [TimeSpan]::FromSeconds(15)

function Get-LocalCsrfToken {
    $response = $client.GetAsync("$normalizedBaseUrl/api/v1/auth/csrf").GetAwaiter().GetResult()
    try {
        Assert-ExpectedStatus -Response $response -ExpectedStatus 200 -Operation "CSRF initialization"
        $payload = $response.Content.ReadAsStringAsync().GetAwaiter().GetResult() | ConvertFrom-Json
        $token = [string]$payload.token
        if ([string]::IsNullOrWhiteSpace($token)) {
            throw "CSRF initialization returned no request token."
        }
        return $token
    } finally {
        $response.Dispose()
    }
}

function Send-LocalAvatarPut {
    param(
        [Parameter(Mandatory = $true)][string]$CsrfToken,
        [Parameter(Mandatory = $true)][byte[]]$Bytes,
        [Parameter(Mandatory = $true)][string]$ContentType
    )

    $request = [System.Net.Http.HttpRequestMessage]::new(
        [System.Net.Http.HttpMethod]::Put,
        "$normalizedBaseUrl/api/v1/profile/avatar"
    )
    [void]$request.Headers.TryAddWithoutValidation("X-XSRF-TOKEN", $CsrfToken)
    $request.Content = [System.Net.Http.ByteArrayContent]::new($Bytes)
    $request.Content.Headers.ContentType = [System.Net.Http.Headers.MediaTypeHeaderValue]::new($ContentType)
    try {
        return $client.SendAsync($request).GetAwaiter().GetResult()
    } finally {
        $request.Dispose()
    }
}

function Send-LocalAvatarDelete {
    param([Parameter(Mandatory = $true)][string]$CsrfToken)

    $request = [System.Net.Http.HttpRequestMessage]::new(
        [System.Net.Http.HttpMethod]::Delete,
        "$normalizedBaseUrl/api/v1/profile/avatar"
    )
    [void]$request.Headers.TryAddWithoutValidation("X-XSRF-TOKEN", $CsrfToken)
    try {
        return $client.SendAsync($request).GetAwaiter().GetResult()
    } finally {
        $request.Dispose()
    }
}

function Assert-ExpectedStatus {
    param(
        [Parameter(Mandatory = $true)][System.Net.Http.HttpResponseMessage]$Response,
        [Parameter(Mandatory = $true)][int]$ExpectedStatus,
        [Parameter(Mandatory = $true)][string]$Operation
    )

    $actualStatus = [int]$Response.StatusCode
    if ($actualStatus -eq $ExpectedStatus) {
        return
    }
    $errorCode = ""
    $body = $Response.Content.ReadAsStringAsync().GetAwaiter().GetResult()
    if (-not [string]::IsNullOrWhiteSpace($body)) {
        try {
            $problem = $body | ConvertFrom-Json
            $errorCode = [string]$problem.errorCode
        } catch {
            $errorCode = ""
        }
    }
    $suffix = if ([string]::IsNullOrWhiteSpace($errorCode)) { "" } else { " ($errorCode)" }
    throw "$Operation returned HTTP $actualStatus$suffix."
}

$csrfToken = ""
$previousBytes = $null
$previousContentType = "image/png"
$hadPreviousAvatar = $false
$requiresRestore = $false
$completed = $false

try {
    $csrfToken = Get-LocalCsrfToken
    $loginRequest = [System.Net.Http.HttpRequestMessage]::new(
        [System.Net.Http.HttpMethod]::Post,
        "$normalizedBaseUrl/api/v1/auth/login"
    )
    [void]$loginRequest.Headers.TryAddWithoutValidation("X-XSRF-TOKEN", $csrfToken)
    $loginJson = @{
        username = $username
        password = $password
        rememberMe = $false
    } | ConvertTo-Json -Compress
    $loginRequest.Content = [System.Net.Http.StringContent]::new(
        $loginJson,
        [System.Text.Encoding]::UTF8,
        "application/json"
    )
    try {
        $loginResponse = $client.SendAsync($loginRequest).GetAwaiter().GetResult()
    } finally {
        $loginRequest.Dispose()
    }
    try {
        if ([int]$loginResponse.StatusCode -eq 401 -and $usingBootstrapCredential) {
            throw (
                "Identity login returned HTTP 401 because the bootstrap password is no longer current. " +
                "This is expected after a password change; rerun with -Credential (Get-Credential)."
            )
        }
        Assert-ExpectedStatus -Response $loginResponse -ExpectedStatus 200 -Operation "Identity login"
    } finally {
        $loginResponse.Dispose()
    }

    # Login creates a new identity session, so refresh its paired request token.
    $csrfToken = Get-LocalCsrfToken
    $notificationResponse = $client.GetAsync(
        "$normalizedBaseUrl/api/v1/notifications?unreadOnly=false&limit=1"
    ).GetAwaiter().GetResult()
    try {
        Assert-ExpectedStatus -Response $notificationResponse -ExpectedStatus 200 -Operation "Personal notifications"
    } finally {
        $notificationResponse.Dispose()
    }
    $initialResponse = $client.GetAsync("$normalizedBaseUrl/api/v1/profile/avatar").GetAwaiter().GetResult()
    try {
        $initialStatus = [int]$initialResponse.StatusCode
        if ($initialStatus -eq 200) {
            $hadPreviousAvatar = $true
            $previousBytes = $initialResponse.Content.ReadAsByteArrayAsync().GetAwaiter().GetResult()
            $previousContentType = [string]$initialResponse.Content.Headers.ContentType.MediaType
        } elseif ($initialStatus -ne 204) {
            Assert-ExpectedStatus -Response $initialResponse -ExpectedStatus 204 -Operation "Initial avatar read"
        }
    } finally {
        $initialResponse.Dispose()
    }

    # Cover a .jpg selection whose bytes are actually WebP, as seen in clipboard exports.
    [byte[]]$testAvatar = @(
        [byte]0x52, [byte]0x49, [byte]0x46, [byte]0x46,
        [byte]0x04, [byte]0x00, [byte]0x00, [byte]0x00,
        [byte]0x57, [byte]0x45, [byte]0x42, [byte]0x50
    )
    $uploadResponse = Send-LocalAvatarPut -CsrfToken $csrfToken -Bytes $testAvatar -ContentType "image/jpeg"
    try {
        Assert-ExpectedStatus -Response $uploadResponse -ExpectedStatus 204 -Operation "Avatar upload"
    } finally {
        $uploadResponse.Dispose()
    }
    $requiresRestore = $true

    $readResponse = $client.GetAsync("$normalizedBaseUrl/api/v1/profile/avatar").GetAwaiter().GetResult()
    try {
        Assert-ExpectedStatus -Response $readResponse -ExpectedStatus 200 -Operation "Avatar read-back"
        $actualBytes = $readResponse.Content.ReadAsByteArrayAsync().GetAwaiter().GetResult()
        if ($actualBytes.Length -ne $testAvatar.Length) {
            throw "Avatar read-back length mismatch."
        }
        for ($index = 0; $index -lt $testAvatar.Length; $index++) {
            if ($actualBytes[$index] -ne $testAvatar[$index]) {
                throw "Avatar read-back content mismatch."
            }
        }
    } finally {
        $readResponse.Dispose()
    }

    $deleteResponse = Send-LocalAvatarDelete -CsrfToken $csrfToken
    try {
        Assert-ExpectedStatus -Response $deleteResponse -ExpectedStatus 204 -Operation "Avatar delete"
    } finally {
        $deleteResponse.Dispose()
    }
    if (-not $hadPreviousAvatar) {
        $requiresRestore = $false
    }
    $completed = $true
} finally {
    if ($requiresRestore) {
        if ($hadPreviousAvatar) {
            $restoreResponse = Send-LocalAvatarPut `
                -CsrfToken $csrfToken -Bytes $previousBytes -ContentType $previousContentType
            try {
                Assert-ExpectedStatus -Response $restoreResponse -ExpectedStatus 204 -Operation "Avatar restoration"
            } finally {
                $restoreResponse.Dispose()
            }
        } else {
            $cleanupResponse = Send-LocalAvatarDelete -CsrfToken $csrfToken
            try {
                Assert-ExpectedStatus -Response $cleanupResponse -ExpectedStatus 204 -Operation "Avatar cleanup"
            } finally {
                $cleanupResponse.Dispose()
            }
        }
    }
    $client.Dispose()
    $handler.Dispose()
}

if ($completed) {
    Write-Output "Identity HTTP chain passed: login=200, notifications=200, disguised WebP/JPG avatar upload=204, read=200, delete=204; original avatar state restored."
}
