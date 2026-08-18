#requires -Version 5.1
[CmdletBinding()]
param(
  [string]$RemoteHost = "218.240.184.58",
  [string]$RemoteUser = "tosadmin",
  [string]$RemoteSourceDir = "/home/tosadmin/TOS-source",
  [string]$RemoteDeployDir = "/home/tosadmin/TOS",
  [switch]$DryRun,
  [switch]$SkipFetch,
  [switch]$NoCache
)

$ErrorActionPreference = "Stop"
Set-StrictMode -Version Latest

function Write-Step {
  param([string]$Message)
  Write-Host ""
  Write-Host "[deploy-beijing] $Message"
}

function Require-Command {
  param([string]$Name)
  if (-not (Get-Command $Name -ErrorAction SilentlyContinue)) {
    throw "Missing required command: $Name"
  }
}

function Resolve-NpmCommand {
  param([string]$RepoRoot)

  $repoNodeModules = [System.IO.Path]::GetFullPath((Join-Path $RepoRoot "node_modules"))
  $npmCmdCandidates = @(Get-Command npm.cmd -All -ErrorAction SilentlyContinue)
  foreach ($candidate in $npmCmdCandidates) {
    $candidatePath = [System.IO.Path]::GetFullPath($candidate.Source)
    if (-not $candidatePath.StartsWith($repoNodeModules, [System.StringComparison]::OrdinalIgnoreCase)) {
      return $candidatePath
    }
  }

  $npmCommand = Get-Command npm -ErrorAction SilentlyContinue
  if ($null -eq $npmCommand) {
    throw "Missing required command: npm"
  }
  return $npmCommand.Source
}

function Get-RequiredProcessEnvironmentValue {
  param([Parameter(Mandatory = $true)][string]$Name)

  $value = [Environment]::GetEnvironmentVariable($Name, "Process")
  if ([string]::IsNullOrWhiteSpace($value)) {
    throw "Missing required non-sensitive deployment URL environment variable: $Name"
  }
  return $value.Trim()
}

function ConvertTo-Utf8Base64 {
  param([Parameter(Mandatory = $true)][string]$Value)
  return [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($Value))
}

function Invoke-External {
  param(
    [Parameter(Mandatory = $true)][string]$File,
    [string[]]$Arguments = @()
  )

  Write-Host ("> {0} {1}" -f $File, ($Arguments -join " "))
  & $File @Arguments

  if ($LASTEXITCODE -ne 0) {
    throw "$File failed with exit code $LASTEXITCODE"
  }
}

function New-Utf8NoBomTemporaryFile {
  param([Parameter(Mandatory = $true)][string]$InputText)

  $normalizedInputText = $InputText -replace "`r`n?", "`n"
  $inputFile = New-TemporaryFile
  $utf8NoBom = New-Object System.Text.UTF8Encoding -ArgumentList $false
  [System.IO.File]::WriteAllText($inputFile.FullName, $normalizedInputText, $utf8NoBom)
  return $inputFile
}

function Invoke-RemoteBashScript {
  param(
    [Parameter(Mandatory = $true)][string]$RemoteTarget,
    [Parameter(Mandatory = $true)][string]$ScriptText,
    [string[]]$Arguments = @()
  )

  $scriptFile = New-Utf8NoBomTemporaryFile -InputText $ScriptText
  $scriptFilePath = [System.IO.Path]::GetFullPath($scriptFile.FullName)
  $tempRoot = [System.IO.Path]::GetFullPath([System.IO.Path]::GetTempPath())
  if (-not $scriptFilePath.StartsWith($tempRoot, [System.StringComparison]::OrdinalIgnoreCase)) {
    throw "Refusing to use non-temp local remote script file: $scriptFilePath"
  }

  $remoteScriptPath = "/tmp/tos-beijing-deploy-$([System.Guid]::NewGuid().ToString("N")).sh"
  try {
    Invoke-External -File scp -Arguments @($scriptFilePath, "${RemoteTarget}:$remoteScriptPath")
    Invoke-External -File ssh -Arguments (@("-n", $RemoteTarget, "bash", $remoteScriptPath) + $Arguments)
  } finally {
    & ssh -n $RemoteTarget rm -f $remoteScriptPath
    if ($LASTEXITCODE -ne 0) {
      Write-Warning "Failed to remove remote temporary script: $remoteScriptPath"
      $global:LASTEXITCODE = 0
    }
  }
}

function Get-GitOutput {
  param([string[]]$Arguments)
  $output = & git @Arguments
  if ($LASTEXITCODE -ne 0) {
    throw "git $($Arguments -join ' ') failed with exit code $LASTEXITCODE"
  }
  return (($output | Out-String).Trim())
}

$repoRoot = Resolve-Path (Join-Path $PSScriptRoot "..\..")
Set-Location $repoRoot

foreach ($commandName in @("git", "ssh", "scp")) {
  Require-Command $commandName
}
$npmCommand = Resolve-NpmCommand -RepoRoot $repoRoot

$remoteTarget = "${RemoteUser}@${RemoteHost}"
$remoteReleaseDir = "$RemoteSourceDir/release/server"
$remoteUploadsDir = "$RemoteDeployDir/.deploy_uploads"
$dockerNoCache = if ($NoCache) { "1" } else { "0" }

Write-Step "Checking local Git state"
Invoke-External -File git -Arguments @("status", "--short", "--branch")

$branch = Get-GitOutput @("branch", "--show-current")
if ($branch -ne "main") {
  throw "Refusing to deploy Beijing from branch '$branch'. Switch to main and align it with gitea/main first."
}

$dirtyStatus = & git status --porcelain
if ($LASTEXITCODE -ne 0) {
  throw "git status --porcelain failed with exit code $LASTEXITCODE"
}
if (($dirtyStatus | Measure-Object).Count -gt 0) {
  if ($DryRun) {
    Write-Warning "Working tree is dirty. Dry-run will continue, but real deployment requires a clean worktree."
  } else {
    Write-Host ($dirtyStatus -join [Environment]::NewLine)
    throw "Refusing to create a formal server package from a dirty worktree."
  }
}

if (-not $SkipFetch) {
  Write-Step "Fetching Gitea main"
  Invoke-External -File git -Arguments @("fetch", "gitea", "main", "--prune")
}

if ($DryRun) {
  Write-Host "> git merge --ff-only gitea/main"
  Write-Host "DRY-RUN: skipped local fast-forward merge."
} else {
  Write-Step "Fast-forwarding local main to gitea/main"
  Invoke-External -File git -Arguments @("merge", "--ff-only", "gitea/main")
}

$head = Get-GitOutput @("rev-parse", "HEAD")
$giteaMain = Get-GitOutput @("rev-parse", "gitea/main")
if ($head -ne $giteaMain) {
  $message = "Local HEAD ($head) does not match gitea/main ($giteaMain)."
  if ($DryRun) {
    Write-Warning $message
  } else {
    throw "$message Push or fast-forward main before deploying."
  }
}

Write-Step "Running server package checks"
Invoke-External -File $npmCommand -Arguments @("run", "test:server-package")
Invoke-External -File $npmCommand -Arguments @("run", "server:package:dry-run")

if ($DryRun) {
  Write-Step "Dry-run complete"
  Write-Host "Would create package with: npm run server:package"
  Write-Host "Would upload package to: ${remoteTarget}:$remoteReleaseDir/"
  Write-Host "Would apply package from: $remoteUploadsDir"
  exit 0
}

$portalPublicUrlBase64 = ConvertTo-Utf8Base64 (
  Get-RequiredProcessEnvironmentValue -Name "TOS_PORTAL_PUBLIC_URL"
)
$identityPublicBaseUrlBase64 = ConvertTo-Utf8Base64 (
  Get-RequiredProcessEnvironmentValue -Name "TOS_IDENTITY_PUBLIC_BASE_URL"
)
$cloudrevePublicBaseUrlBase64 = ConvertTo-Utf8Base64 (
  Get-RequiredProcessEnvironmentValue -Name "TOS_CLOUDREVE_PUBLIC_BASE_URL"
)

Write-Step "Creating standard server update package"
Invoke-External -File $npmCommand -Arguments @("run", "server:package")

$releaseDir = Join-Path $repoRoot "release\server"
$package = Get-ChildItem $releaseDir -Filter "tos-server-update-*.tar.gz" |
  Sort-Object LastWriteTime -Descending |
  Select-Object -First 1

if ($null -eq $package) {
  throw "No server package found in $releaseDir"
}

Write-Step "Preparing remote package directories"
$prepareRemoteScript = @'
set -euo pipefail
REMOTE_RELEASE_DIR="$1"
REMOTE_DEPLOY_DIR="$2"
mkdir -p "$REMOTE_RELEASE_DIR" "$REMOTE_DEPLOY_DIR/.deploy_uploads"
test -f "$REMOTE_DEPLOY_DIR/docker-compose.tos.yml" || {
  echo "Missing deployment compose file: $REMOTE_DEPLOY_DIR/docker-compose.tos.yml" >&2
  exit 1
}
'@
Invoke-RemoteBashScript -RemoteTarget $remoteTarget -ScriptText $prepareRemoteScript -Arguments @($remoteReleaseDir, $RemoteDeployDir)

Write-Step "Uploading $($package.Name) to Beijing server source release directory"
Invoke-External -File scp -Arguments @($package.FullName, "${remoteTarget}:$remoteReleaseDir/")

Write-Step "Applying package on Beijing server"
$applyRemoteScript = @'
set -euo pipefail
PACKAGE_NAME="$1"
REMOTE_SOURCE_DIR="$2"
REMOTE_DEPLOY_DIR="$3"
DOCKER_NO_CACHE="$4"
PORTAL_PUBLIC_URL_BASE64="$5"
IDENTITY_PUBLIC_BASE_URL_BASE64="$6"
CLOUDREVE_PUBLIC_BASE_URL_BASE64="$7"

SOURCE_PKG="$REMOTE_SOURCE_DIR/release/server/$PACKAGE_NAME"
UPLOAD_PKG="$REMOTE_DEPLOY_DIR/.deploy_uploads/$PACKAGE_NAME"
DEPLOY_ID="$(date +%Y%m%d%H%M%S)"
WORK="$REMOTE_DEPLOY_DIR/.deploy_uploads/work/$DEPLOY_ID"

test -f "$SOURCE_PKG" || { echo "Missing package: $SOURCE_PKG" >&2; exit 1; }
test -f "$REMOTE_DEPLOY_DIR/docker-compose.tos.yml" || {
  echo "Missing deployment compose file: $REMOTE_DEPLOY_DIR/docker-compose.tos.yml" >&2
  exit 1
}

command -v base64 >/dev/null 2>&1 || {
  echo "Missing required command: base64" >&2
  exit 1
}
export TOS_PORTAL_PUBLIC_URL="$(printf '%s' "$PORTAL_PUBLIC_URL_BASE64" | base64 --decode)"
export TOS_IDENTITY_PUBLIC_BASE_URL="$(printf '%s' "$IDENTITY_PUBLIC_BASE_URL_BASE64" | base64 --decode)"
export TOS_CLOUDREVE_PUBLIC_BASE_URL="$(printf '%s' "$CLOUDREVE_PUBLIC_BASE_URL_BASE64" | base64 --decode)"

mkdir -p "$REMOTE_DEPLOY_DIR/.deploy_uploads" "$REMOTE_DEPLOY_DIR/.deploy_uploads/work"
cp -f "$SOURCE_PKG" "$UPLOAD_PKG"
rm -rf "$WORK"
mkdir -p "$WORK"
tar -xzf "$UPLOAD_PKG" -C "$WORK"

cd "$REMOTE_DEPLOY_DIR"
TOS_DOCKER_NO_CACHE="$DOCKER_NO_CACHE" PKG="$PWD/.deploy_uploads/$PACKAGE_NAME" DEPLOY_ID="$DEPLOY_ID" TOS_ROOT="$PWD" bash "$WORK/deploy/apply-server-update.sh"

sudo docker compose -f docker-compose.tos.yml ps
if ! curl -fsSI http://127.0.0.1/tos/ >/dev/null; then
  curl -fsSI http://127.0.0.1:18080/ >/dev/null
fi
if ! curl -fsS http://127.0.0.1/tos/desktop-api/health; then
  curl -fsS http://127.0.0.1:18000/
fi

echo "Deployed $PACKAGE_NAME with deployId=$DEPLOY_ID"
'@
Invoke-RemoteBashScript -RemoteTarget $remoteTarget -ScriptText $applyRemoteScript -Arguments @(
  $package.Name,
  $RemoteSourceDir,
  $RemoteDeployDir,
  $dockerNoCache,
  $portalPublicUrlBase64,
  $identityPublicBaseUrlBase64,
  $cloudrevePublicBaseUrlBase64
)

Write-Step "Done"
Write-Host "Package kept on Beijing server: $remoteReleaseDir/$($package.Name)"
