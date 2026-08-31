function Get-TosLocalAutomationCheckpointSigningKeyPath {
    param([Parameter(Mandatory = $true)][string]$RepoRoot)

    return Join-Path $RepoRoot ".tos-local\backend\automation-checkpoint-signing.key"
}

function New-TosLocalAutomationCheckpointSigningKey {
    $bytes = New-Object byte[] 48
    $random = [System.Security.Cryptography.RandomNumberGenerator]::Create()
    try {
        $random.GetBytes($bytes)
    }
    finally {
        $random.Dispose()
    }
    return [Convert]::ToBase64String($bytes).TrimEnd("=").Replace("+", "-").Replace("/", "_")
}

function Protect-TosLocalAutomationCheckpointSigningKey {
    param([Parameter(Mandatory = $true)][string]$Path)

    $currentUser = [System.Security.Principal.WindowsIdentity]::GetCurrent().User
    if ($null -eq $currentUser) {
        throw "无法识别当前 Windows 用户，不能保护本机自动化 checkpoint 签名密钥。"
    }

    $ownerSecurity = [System.IO.File]::GetAccessControl(
        $Path,
        [System.Security.AccessControl.AccessControlSections]::Owner
    )
    $currentOwner = $ownerSecurity.GetOwner([System.Security.Principal.SecurityIdentifier])
    if (-not $currentOwner.Equals($currentUser)) {
        throw "本机自动化 checkpoint 签名密钥不属于当前 Windows 用户，拒绝使用。"
    }

    $security = New-Object System.Security.AccessControl.FileSecurity
    # The existing owner can always rewrite the DACL, but setting the owner field
    # again requires WRITE_OWNER. Workspace ACLs commonly grant Modify without
    # WRITE_OWNER, so preserve the already-verified owner instead of rewriting it.
    $security.SetAccessRuleProtection($true, $false)
    $allowedIdentities = @(
        $currentUser,
        (New-Object System.Security.Principal.SecurityIdentifier("S-1-5-18")),
        (New-Object System.Security.Principal.SecurityIdentifier("S-1-5-32-544"))
    )
    foreach ($identity in $allowedIdentities) {
        $rule = New-Object System.Security.AccessControl.FileSystemAccessRule(
            $identity,
            [System.Security.AccessControl.FileSystemRights]::FullControl,
            [System.Security.AccessControl.AccessControlType]::Allow
        )
        [void]$security.AddAccessRule($rule)
    }
    [System.IO.File]::SetAccessControl($Path, $security)
}

function Read-TosLocalAutomationCheckpointSigningKey {
    param([Parameter(Mandatory = $true)][string]$Path)

    $value = [System.IO.File]::ReadAllText($Path, [System.Text.Encoding]::UTF8).Trim()
    $byteCount = [System.Text.Encoding]::UTF8.GetByteCount($value)
    if ($byteCount -lt 32 -or $value -notmatch "^[A-Za-z0-9_-]{43,128}$") {
        throw "本机自动化 checkpoint 签名密钥文件无效，请恢复原文件或重新初始化本地运行目录。"
    }
    return $value
}

function Read-TosLocalAutomationCheckpointSigningKeyWithRetry {
    param(
        [Parameter(Mandatory = $true)][string]$Path,
        [int]$MaximumAttempts = 20,
        [int]$RetryDelayMilliseconds = 50
    )

    for ($attempt = 1; $attempt -le $MaximumAttempts; $attempt++) {
        try {
            Protect-TosLocalAutomationCheckpointSigningKey -Path $Path
            return Read-TosLocalAutomationCheckpointSigningKey -Path $Path
        }
        catch [System.IO.IOException] {
            if ($attempt -eq $MaximumAttempts) {
                throw "读取本机自动化 checkpoint 签名密钥超时，请确认没有其他启动进程正在初始化该文件。"
            }
            Start-Sleep -Milliseconds $RetryDelayMilliseconds
        }
    }
}

function Get-OrCreate-TosLocalAutomationCheckpointSigningKey {
    param([Parameter(Mandatory = $true)][string]$RepoRoot)

    $path = Get-TosLocalAutomationCheckpointSigningKeyPath -RepoRoot $RepoRoot
    if (Test-Path -LiteralPath $path -PathType Leaf) {
        return Read-TosLocalAutomationCheckpointSigningKeyWithRetry -Path $path
    }

    $directory = Split-Path -Parent $path
    [void](New-Item -ItemType Directory -Path $directory -Force)
    $generated = New-TosLocalAutomationCheckpointSigningKey
    $stream = $null
    $writer = $null
    try {
        try {
            $stream = [System.IO.File]::Open(
                $path,
                [System.IO.FileMode]::CreateNew,
                [System.IO.FileAccess]::Write,
                [System.IO.FileShare]::None
            )
            $writer = New-Object System.IO.StreamWriter(
                $stream,
                (New-Object System.Text.UTF8Encoding($false))
            )
            $stream = $null
            $writer.WriteLine($generated)
        }
        catch [System.IO.IOException] {
            if (-not (Test-Path -LiteralPath $path -PathType Leaf)) {
                throw
            }
        }
    }
    finally {
        if ($null -ne $writer) {
            $writer.Dispose()
        }
        if ($null -ne $stream) {
            $stream.Dispose()
        }
    }

    # 并发启动时始终以最终落盘值为准，避免两个后端进程使用不同密钥。
    return Read-TosLocalAutomationCheckpointSigningKeyWithRetry -Path $path
}
