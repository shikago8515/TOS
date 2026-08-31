import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { createConnection } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { createHmac } from 'node:crypto'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { assertLoopbackHost, parseSmtpOptions, startSmtpSink } from './local-smtp-sink.mjs'

const localDirectory = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(localDirectory, '..', '..')
const launcherPath = join(localDirectory, 'start-local-services.ps1')
const standaloneIdentityLauncherPath = join(localDirectory, 'start-local-identity.ps1')
const developmentSmtpPath = join(localDirectory, 'development-smtp.ps1')
const identityEnvironmentPath = join(localDirectory, 'identity-environment.ps1')
const identityMinioPath = join(localDirectory, 'identity-minio.ps1')
const identityMinioComposePath = join(localDirectory, 'identity-minio.compose.yml')
const localSettingsPath = join(localDirectory, 'local-settings.ps1')
const databaseSetupPath = join(localDirectory, 'setup-tos-databases.ps1')
const runObserverLocalPath = join(localDirectory, 'run-observer-local.ps1')
const runObserverExamplePath = join(localDirectory, 'run-observer.env.example')
const automationCheckpointKeyPath = join(localDirectory, 'automation-checkpoint-key.ps1')
const stopOwnedServicePath = join(localDirectory, 'stop-owned-local-service.ps1')
const rootPackagePath = join(repoRoot, 'package.json')
const mysqlStorePath = join(repoRoot, 'tms-backend', 'utils', 'mysql_store.py')
const ticketOwnerScheduleStorePath = join(repoRoot, 'tms-backend', 'utils', 'ticket_owner_schedule_store.py')
const identityMigrationDirectory = join(repoRoot, 'tms-identity-service', 'src', 'main', 'resources', 'db', 'migration')

test('SMTP sink refuses non-loopback bind addresses and storage outside its controlled root', () => {
  assert.throws(() => assertLoopbackHost('0.0.0.0'), /exactly 127\.0\.0\.1/)
  assert.throws(() => assertLoopbackHost('192.0.2.10'), /exactly 127\.0\.0\.1/)
  assert.throws(
    () => parseSmtpOptions(['--storage-dir', resolve(repoRoot, 'mail-outside-runtime')]),
    /controlled local runtime root/,
  )
})

test('SMTP sink accepts JavaMail-style SMTP and stores dot-unstuffed content without console output', async (context) => {
  const controlledRoot = await mkdtemp(join(tmpdir(), 'tos-smtp-protocol-'))
  const storageDir = join(controlledRoot, 'mail')
  const sink = await startSmtpSink({
    host: '127.0.0.1',
    port: 0,
    allowedStorageRoot: controlledRoot,
    storageDir,
  })
  context.after(async () => {
    await sink.close()
    await rm(controlledRoot, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    })
  })

  const client = await connectSmtp(sink.address.port)
  assert.match((await client.readResponse()).join('\n'), /^220 /)
  client.send('EHLO java-mail.local')
  assert.match((await client.readResponse()).join('\n'), /250-SIZE 1048576/)
  client.send('MAIL FROM:<sender@example.test>')
  assert.match((await client.readResponse())[0], /^250 /)
  client.send('RCPT TO:<developer@example.test>')
  assert.match((await client.readResponse())[0], /^250 /)
  client.send('DATA')
  assert.match((await client.readResponse())[0], /^354 /)
  client.sendRaw([
    'From: sender@example.test',
    'To: developer@example.test',
    'Subject: Local verification',
    '',
    'Verification code: 123456',
    '..dot-stuffed line',
    '.',
    '',
  ].join('\r\n'))
  assert.match((await client.readResponse())[0], /^250 /)
  client.send('QUIT')
  assert.match((await client.readResponse())[0], /^221 /)
  client.close()

  const files = (await readdir(storageDir)).filter((name) => name.endsWith('.eml'))
  assert.equal(files.length, 1)
  const message = await readFile(join(storageDir, files[0]), 'utf8')
  assert.match(message, /Verification code: 123456/)
  assert.match(message, /\r\n\.dot-stuffed line\r\n/)
})

test('SMTP sink enforces per-message/count limits and never deletes unmanaged files', async (context) => {
  const controlledRoot = await mkdtemp(join(tmpdir(), 'tos-smtp-limits-'))
  const storageDir = join(controlledRoot, 'mail')
  const sink = await startSmtpSink({
    host: '127.0.0.1',
    port: 0,
    allowedStorageRoot: controlledRoot,
    storageDir,
    maxMessageBytes: 160,
    maxTotalBytes: 320,
    maxMessages: 1,
  })
  context.after(async () => {
    await sink.close()
    await rm(controlledRoot, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    })
  })
  await writeFile(join(storageDir, 'keep.eml'), 'unmanaged mail')
  await writeFile(join(storageDir, 'keep.partial'), 'unmanaged partial')

  await sendMessage(sink.address.port, 'Subject: first\r\n\r\nfirst')
  await sendMessage(sink.address.port, 'Subject: second\r\n\r\nsecond')
  const afterPrune = await readdir(storageDir)
  assert.equal(afterPrune.filter((name) => /^\d{8}T\d{9}Z-[a-f0-9]{12}\.eml$/.test(name)).length, 1)
  assert(afterPrune.includes('keep.eml'))
  assert(afterPrune.includes('keep.partial'))

  const oversized = await connectSmtp(sink.address.port)
  await oversized.readResponse()
  for (const command of ['EHLO test', 'MAIL FROM:<a@test>', 'RCPT TO:<b@test>', 'DATA']) {
    oversized.send(command)
    await oversized.readResponse()
  }
  oversized.sendRaw(`${'x'.repeat(200)}\r\n.\r\n`)
  assert.match((await oversized.readResponse())[0], /^552 /)
  oversized.close()
})

test('development SMTP importer accepts only QQ implicit SSL and never reports the authorization code', {
  skip: process.platform !== 'win32',
}, async (context) => {
  const controlledRoot = await mkdtemp(join(tmpdir(), 'tos-development-smtp-'))
  context.after(() => rm(controlledRoot, { recursive: true, force: true }))
  const validPath = join(controlledRoot, 'application.yml')
  await writeFile(validPath, [
    'email:',
    '  send-email: developer@qq.com',
    '  auth-code: test-only-qq-authorization',
    '  smtp-host: smtp.qq.com',
    '  smtp-port: 465',
    'server:',
    '  port: 9999',
    '',
  ].join('\n'))

  const escapePowerShell = (value) => value.replaceAll("'", "''")
  const validCommand = [
    `. '${escapePowerShell(developmentSmtpPath)}'`,
    `$configuration = Get-TosDevelopmentSmtpConfiguration -ConfigPath '${escapePowerShell(validPath)}'`,
    'Write-Output "$($configuration.Host)|$($configuration.Port)|$($configuration.SslEnabled)|$($configuration.Username)"',
  ].join('; ')
  const accepted = spawnSync('powershell.exe', ['-NoProfile', '-Command', validCommand], { encoding: 'utf8' })
  assert.equal(accepted.status, 0, accepted.stderr)
  assert.equal(accepted.stdout.trim(), 'smtp.qq.com|465|True|developer@qq.com')
  assert.doesNotMatch(`${accepted.stdout}${accepted.stderr}`, /test-only-qq-authorization/)

  const invalidPath = join(controlledRoot, 'invalid.yml')
  await writeFile(invalidPath, [
    'email:',
    '  send-email: developer@qq.com',
    '  auth-code: must-not-leak',
    '  smtp-host: mail.example.test',
    '  smtp-port: 465',
    '',
  ].join('\n'))
  const invalidCommand = [
    `. '${escapePowerShell(developmentSmtpPath)}'`,
    `Get-TosDevelopmentSmtpConfiguration -ConfigPath '${escapePowerShell(invalidPath)}'`,
  ].join('; ')
  const rejected = spawnSync('powershell.exe', ['-NoProfile', '-Command', invalidCommand], { encoding: 'utf8' })
  assert.notEqual(rejected.status, 0)
  assert.match(rejected.stderr, /QQ SMTP over implicit SSL/)
  assert.doesNotMatch(`${rejected.stdout}${rejected.stderr}`, /must-not-leak/)
})

test('identity application uses literal values while private QQ SMTP remains externally loaded', async () => {
  const application = await readFile(join(repoRoot, 'tms-identity-service', 'src', 'main', 'resources', 'application.yml'), 'utf8')
  const exampleEnvironment = await readFile(join(repoRoot, 'tms-identity-service', '.env.example'), 'utf8')
  assert.match(application, /mail\.smtp\.ssl\.enable: false/)
  assert.match(application, /mail\.smtp\.ssl\.protocols: TLSv1\.2/)
  assert.doesNotMatch(application, /\$\{/)
  assert.match(exampleEnvironment, /TOS_IDENTITY_DEV_SMTP_CONFIG_PATH=C:\/path\/to\/development\/application\.yml/)
  assert.doesNotMatch(exampleEnvironment, /auth-code\s*=/i)
})

test('identity environment parser rejects duplicate keys without exposing their values', {
  skip: process.platform !== 'win32',
}, async (context) => {
  const controlledRoot = await mkdtemp(join(tmpdir(), 'tos-identity-environment-'))
  context.after(() => rm(controlledRoot, { recursive: true, force: true }))
  const environmentPath = join(controlledRoot, '.env')
  await writeFile(environmentPath, [
    'TOS_IDENTITY_MINIO_SECRET_KEY=first-secret-value',
    'TOS_IDENTITY_MINIO_SECRET_KEY=second-secret-value',
    '',
  ].join('\n'))
  const escapePowerShell = (value) => value.replaceAll("'", "''")
  const command = [
    `. '${escapePowerShell(identityEnvironmentPath)}'`,
    `Read-TosIdentityEnvironment -Path '${escapePowerShell(environmentPath)}'`,
  ].join('; ')
  const result = spawnSync('powershell.exe', ['-NoProfile', '-Command', command], { encoding: 'utf8' })

  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /duplicate key TOS_IDENTITY_MINIO_SECRET_KEY/)
  assert.doesNotMatch(`${result.stdout}${result.stderr}`, /first-secret-value|second-secret-value/)
})

test('dedicated identity MinIO stays loopback-only and receives credentials from the ignored environment', async () => {
  const [helper, compose, exampleEnvironment] = await Promise.all([
    readFile(identityMinioPath, 'utf8'),
    readFile(identityMinioComposePath, 'utf8'),
    readFile(join(repoRoot, 'tms-identity-service', '.env.example'), 'utf8'),
  ])

  assert.match(helper, /http:\/\/127\.0\.0\.1:\$\(\$script:IdentityMinioApiPort\)/)
  assert.match(helper, /"--env-file", \('\"\{0\}\"' -f \$resolvedEnvironmentPath\)/)
  assert.match(helper, /minio\/health\/live/)
  assert.match(helper, /function Invoke-TosNativeCommandSilently/)
  assert.match(helper, /Start-Process[\s\S]*-WindowStyle Hidden[\s\S]*-RedirectStandardError/)
  assert.match(helper, /\$imageInspectExitCode = Invoke-TosNativeCommandSilently/)
  assert.ok(
    helper.indexOf('$composeUpExitCode = Invoke-TosNativeCommandSilently')
      < helper.indexOf('$imageInspectExitCode = Invoke-TosNativeCommandSilently'),
    'compose up must be attempted before the fallback image probe',
  )
  assert.match(
    helper,
    /if \(\$composeUpExitCode -ne 0\) \{[\s\S]*\$imageInspectExitCode = Invoke-TosNativeCommandSilently[\s\S]*throw "Unable to start the dedicated local identity MinIO container\."\s*\}/,
  )
  assert.doesNotMatch(helper, /\$ErrorActionPreference = "Continue"/)
  assert.doesNotMatch(helper, /[^\x00-\x7F]/, 'Windows PowerShell 5.1 requires this BOM-less helper to stay ASCII')
  assert.doesNotMatch(helper, /MINIO_ROOT_(?:USER|PASSWORD)\s*=/)
  assert.match(compose, /127\.0\.0\.1:19010:9000/)
  assert.match(compose, /127\.0\.0\.1:19011:9001/)
  assert.match(compose, /MINIO_ROOT_USER: \$\{TOS_IDENTITY_MINIO_ACCESS_KEY:/)
  assert.match(compose, /MINIO_ROOT_PASSWORD: \$\{TOS_IDENTITY_MINIO_SECRET_KEY:/)
  assert.match(exampleEnvironment, /TOS_IDENTITY_MINIO_ENDPOINT=http:\/\/127\.0\.0\.1:19010/)
  assert.match(exampleEnvironment, /TOS_IDENTITY_MINIO_MANAGED_LOCAL=true/)
})

test('local Run Monitor proxy secret is domain-separated and injected only into the backend', {
  skip: process.platform !== 'win32',
}, async () => {
  const launcher = await readFile(launcherPath, 'utf8')
  const testGatewaySecret = 'test-local-gateway-secret-with-at-least-32-characters'
  const expected = createHmac('sha256', testGatewaySecret)
    .update('tos-local-run-monitor-proxy-v1', 'utf8')
    .digest('hex')
  const escapePowerShell = (value) => value.replaceAll("'", "''")
  const command = [
    `. '${escapePowerShell(identityEnvironmentPath)}'`,
    `Get-TosLocalRunMonitorProxySecret -GatewaySecret '${testGatewaySecret}'`,
  ].join('; ')
  const result = spawnSync('powershell.exe', ['-NoProfile', '-Command', command], { encoding: 'utf8' })

  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.stdout.trim(), expected)
  assert.notEqual(expected, testGatewaySecret)
  assert.match(
    launcher,
    /TOS_FASTAPI_LOCAL_RUN_MONITOR_PROXY_SECRET[\s\S]*Get-TosLocalRunMonitorProxySecret/,
  )
  assert.match(launcher, /TOS_FASTAPI_IDENTITY_MODE"\] = "local"/)
  assert.doesNotMatch(launcher, /TOS_FASTAPI_IDENTITY_MODE"\] = "server"/)
})

test('identity MinIO reuses an existing container before probing a removed image', {
  skip: process.platform !== 'win32',
}, async (context) => {
  const controlledRoot = await mkdtemp(join(tmpdir(), 'tos-identity-minio-order-'))
  context.after(() => rm(controlledRoot, { recursive: true, force: true }))
  const environmentPath = join(controlledRoot, '.env')
  await writeFile(environmentPath, [
    'TOS_IDENTITY_MINIO_ENDPOINT=http://127.0.0.1:19010',
    'TOS_IDENTITY_MINIO_ACCESS_KEY=test-user',
    'TOS_IDENTITY_MINIO_SECRET_KEY=test-secret-value',
    'TOS_IDENTITY_MINIO_AVATAR_BUCKET=tos-profile-assets',
    'TOS_IDENTITY_MINIO_CREATE_BUCKET=true',
    'TOS_IDENTITY_MINIO_MANAGED_LOCAL=true',
    '',
  ].join('\n'))

  const escapePowerShell = (value) => value.replaceAll("'", "''")
  const command = [
    `. '${escapePowerShell(identityMinioPath)}'`,
    'function Get-Command { [CmdletBinding()] param([string]$Name) if ($Name -ne "docker.exe") { throw "unexpected command lookup" }; return [PSCustomObject]@{ Source = "mock-docker.exe" } }',
    'function Invoke-WebRequest { [CmdletBinding()] param([switch]$UseBasicParsing, [string]$Uri, [int]$TimeoutSec) return [PSCustomObject]@{ StatusCode = 200 } }',
    'function Invoke-TosNativeCommandSilently { [CmdletBinding()] param([string]$FilePath, [string[]]$ArgumentList) if ($ArgumentList[0] -eq "compose" -and $ArgumentList[1] -eq "version") { [void]$script:NativeCalls.Add("compose-version"); return 0 }; if ($ArgumentList[0] -eq "compose" -and $ArgumentList -contains "up") { [void]$script:NativeCalls.Add("compose-up"); return $script:ComposeUpExitCode }; if ($ArgumentList[0] -eq "image" -and $ArgumentList[1] -eq "inspect") { [void]$script:NativeCalls.Add("image-inspect"); return $script:ImageInspectExitCode }; throw "unexpected native command" }',
    'function Invoke-MinIoScenario { param([string]$Name, [int]$ComposeUpExitCode, [int]$ImageInspectExitCode) $script:NativeCalls = [System.Collections.Generic.List[string]]::new(); $script:ComposeUpExitCode = $ComposeUpExitCode; $script:ImageInspectExitCode = $ImageInspectExitCode; $errorMessage = ""; try { Ensure-TosLocalIdentityMinio -EnvironmentPath $script:TestEnvironmentPath -TimeoutSeconds 5 | Out-Null } catch { $errorMessage = $_.Exception.Message }; Write-Output "$Name.calls=$($script:NativeCalls -join ",")"; Write-Output "$Name.error=$errorMessage" }',
    `$script:TestEnvironmentPath = '${escapePowerShell(environmentPath)}'`,
    'Invoke-MinIoScenario -Name "existing" -ComposeUpExitCode 0 -ImageInspectExitCode 1',
    'Invoke-MinIoScenario -Name "missing" -ComposeUpExitCode 1 -ImageInspectExitCode 1',
    'Invoke-MinIoScenario -Name "other" -ComposeUpExitCode 1 -ImageInspectExitCode 0',
  ].join('; ')
  const result = spawnSync('powershell.exe', ['-NoProfile', '-Command', command], { encoding: 'utf8' })

  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /existing\.calls=compose-version,compose-up\r?\nexisting\.error=\r?\n/)
  assert.match(result.stdout, /missing\.calls=compose-version,compose-up,image-inspect/)
  assert.match(result.stdout, /missing\.error=The local MinIO image is not installed\./)
  assert.match(result.stdout, /other\.calls=compose-version,compose-up,image-inspect/)
  assert.match(result.stdout, /other\.error=Unable to start the dedicated local identity MinIO container\./)
})

test('native command probe returns an exit code without leaking stderr as a PowerShell error', {
  skip: process.platform !== 'win32',
}, () => {
  const escapePowerShell = (value) => value.replaceAll("'", "''")
  const command = [
    "$ErrorActionPreference = 'Stop'",
    `. '${escapePowerShell(identityMinioPath)}'`,
    '$exitCode = Invoke-TosNativeCommandSilently -FilePath $env:ComSpec -ArgumentList @("/d", "/c", "echo private-native-error 1>&2 & exit /b 7")',
    'if ($exitCode -ne 7) { throw "unexpected exit code" }',
    'Write-Output "controlled-exit=$exitCode"',
  ].join('; ')
  const result = spawnSync('powershell.exe', ['-NoProfile', '-Command', command], { encoding: 'utf8' })

  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /controlled-exit=7/)
  assert.doesNotMatch(`${result.stdout}${result.stderr}`, /private-native-error|NativeCommandError/)
})

test('PowerShell launcher statically locks endpoints, ownership and bounded runtime artifacts', async () => {
  const source = await readFile(launcherPath, 'utf8')
  assert.match(source, /SERVER_ADDRESS\"]\s*=\s*"127\.0\.0\.1"/)
  assert.match(source, /TOS_IDENTITY_DB_URL\"]\s*=\s*"jdbc:mysql:\/\/127\.0\.0\.1:3307\/tos_identity/)
  assert.match(source, /TOS_IDENTITY_REDIS_URL\"]\s*=\s*"redis:\/\/127\.0\.0\.1:6380\/5"/)
  assert.match(source, /Set-TosInsightDatasourceChildEnvironment -RepoRoot \$Root -TargetEnvironment \$startInfo\.Environment/)
  assert.match(source, /Get-ConfiguredDevelopmentSmtp/)
  assert.match(source, /\[void\]\$startInfo\.Environment\.Remove\("TOS_IDENTITY_SMTP_HOST"\)/)
  assert.match(source, /\[void\]\$startInfo\.Environment\.Remove\("TOS_IDENTITY_SMTP_PORT"\)/)
  assert.match(source, /\[void\]\$startInfo\.Environment\.Remove\("TOS_IDENTITY_SMTP_USERNAME"\)/)
  assert.match(source, /\[void\]\$startInfo\.Environment\.Remove\("TOS_IDENTITY_SMTP_PASSWORD"\)/)
  assert.match(source, /Ensure-TosLocalIdentityMinio/)
  assert.match(source, /TOS_SETTINGS_FILE\"]\s*=\s*\(Join-Path \$Root "\.tos-local\\config\\backend-settings\.yaml"\)/)
  assert.doesNotMatch(source, /settings\.local\.yaml/)
  assert.match(source, /TOS_MYSQL_HOST\"]\s*=\s*"127\.0\.0\.1"/)
  assert.match(source, /TOS_REDIS_PORT\"]\s*=\s*"6380"/)
  assert.match(source, /TMS_BACKEND_DATA_DIR\"]\s*=\s*\(Join-Path \$Root "\.tos-local\\data\\backend"\)/)
  assert.match(source, /TOS_CREDENTIAL_KEY_FILE\"]\s*=\s*\(Join-Path \$Root "\.tos-local\\backend\\credential\.key"\)/)
  assert.match(source, /TOS_CREDENTIAL_KEY_REQUIRED\"]\s*=\s*"false"/)
  assert.match(source, /automation-checkpoint-key\.ps1/)
  assert.match(source, /TOS_AUTOMATION_CHECKPOINT_SIGNING_KEY\"]\s*=\s*Get-OrCreate-TosLocalAutomationCheckpointSigningKey -RepoRoot \$Root/)
  assert.match(source, /SERVER_\|MANAGEMENT_/)
  assert.match(source, /\(\?:SPRING\|FLYWAY\|LOGGING\)_/)
  assert.match(source, /\$nameText -match "\^\(\?:TOS\|TMS\)_"/)
  assert.match(source, /Keep the private Cloudreve entry/)
  assert.match(source, /Get-NetTCPConnection/)
  assert.match(source, /Test-OwnedListener/)
  assert.match(source, /\[switch\]\$UseExistingIdentity/)
  assert.match(source, /Test-ExistingIdentityListener/)
  assert.match(source, /com\.luenthai\.tos\.identity\.TosIdentityApplication/)
  assert.match(source, /tms-identity-service\\target/)
  assert.match(source, /\/api\/v1\/auth\/capabilities/)
  assert.match(source, /\$states\[\$service\]\s*=\s*"external"/)
  assert.match(source, /was not recorded as launcher-owned/)
  assert.match(source, /ProcessWindowStyle\]::Hidden/)
  assert.match(source, /ShellExecute \+ Hidden detaches/)
  assert.match(source, /CreateNoWindow\s*=\s*\$true/)
  assert.doesNotMatch(source, /\$pid\s*=/i)
  assert.match(source, /RuntimeLogMaxBytes\s*=\s*512KB/)
  assert.doesNotMatch(source, /Stop-Process|taskkill/i)

  const gitignore = await readFile(join(repoRoot, '.gitignore'), 'utf8')
  assert.match(gitignore, /^\.tos-local\/$/m)
})

test('local automation checkpoint signing key is private, persistent and never printed', {
  skip: process.platform !== 'win32',
}, async (context) => {
  const controlledRoot = await mkdtemp(join(tmpdir(), 'tos-automation-checkpoint-key-'))
  context.after(() => rm(controlledRoot, { recursive: true, force: true }))
  const escapePowerShell = (value) => value.replaceAll("'", "''")
  const command = [
    "$ErrorActionPreference = 'Stop'",
    `. '${escapePowerShell(automationCheckpointKeyPath)}'`,
    `$root = '${escapePowerShell(controlledRoot)}'`,
    '$first = Get-OrCreate-TosLocalAutomationCheckpointSigningKey -RepoRoot $root',
    '$second = Get-OrCreate-TosLocalAutomationCheckpointSigningKey -RepoRoot $root',
    '$path = Get-TosLocalAutomationCheckpointSigningKeyPath -RepoRoot $root',
    '$acl = [System.IO.File]::GetAccessControl($path)',
    '$currentSid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value',
    '$allowedSids = @($currentSid, "S-1-5-18", "S-1-5-32-544")',
    '$unexpectedRules = @($acl.Access | Where-Object { $_.AccessControlType -eq [System.Security.AccessControl.AccessControlType]::Allow -and $allowedSids -notcontains $_.IdentityReference.Translate([System.Security.Principal.SecurityIdentifier]).Value })',
    '$currentUserRule = @($acl.Access | Where-Object { $_.AccessControlType -eq [System.Security.AccessControl.AccessControlType]::Allow -and $_.IdentityReference.Translate([System.Security.Principal.SecurityIdentifier]).Value -eq $currentSid })',
    'Write-Output "same=$($first -eq $second);minimum=$($first.Length -ge 32);exists=$(Test-Path -LiteralPath $path -PathType Leaf);protected=$($acl.AreAccessRulesProtected);unexpected=$($unexpectedRules.Count);current=$($currentUserRule.Count -gt 0)"',
  ].join('; ')
  const result = spawnSync('powershell.exe', ['-NoProfile', '-Command', command], { encoding: 'utf8' })

  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /same=True;minimum=True;exists=True;protected=True;unexpected=0;current=True/)
  const stored = (await readFile(
    join(controlledRoot, '.tos-local', 'backend', 'automation-checkpoint-signing.key'),
    'utf8',
  )).trim()
  assert.ok(stored.length >= 32)
  assert.doesNotMatch(`${result.stdout}${result.stderr}`, new RegExp(stored))

  const concurrentRoot = join(controlledRoot, 'concurrent')
  await mkdir(concurrentRoot, { recursive: true })
  const concurrentCommand = [
    "$ErrorActionPreference = 'Stop'",
    `$helper = '${escapePowerShell(automationCheckpointKeyPath)}'`,
    `$root = '${escapePowerShell(concurrentRoot)}'`,
    '$jobs = @(1..4 | ForEach-Object { Start-Job -ScriptBlock { param($helperPath, $repoRoot); . $helperPath; Get-OrCreate-TosLocalAutomationCheckpointSigningKey -RepoRoot $repoRoot } -ArgumentList $helper, $root })',
    '$null = $jobs | Wait-Job',
    '$values = @($jobs | Receive-Job)',
    '$jobs | Remove-Job -Force',
    '$unique = @($values | Select-Object -Unique)',
    'Write-Output "count=$($values.Count);same=$($unique.Count -eq 1);minimum=$($unique[0].Length -ge 32)"',
  ].join('; ')
  const concurrentResult = spawnSync(
    'powershell.exe',
    ['-NoProfile', '-Command', concurrentCommand],
    { encoding: 'utf8', timeout: 30_000 },
  )
  assert.equal(concurrentResult.status, 0, concurrentResult.stderr)
  assert.match(concurrentResult.stdout, /count=4;same=True;minimum=True/)
  const concurrentStored = (await readFile(
    join(concurrentRoot, '.tos-local', 'backend', 'automation-checkpoint-signing.key'),
    'utf8',
  )).trim()
  assert.doesNotMatch(
    `${concurrentResult.stdout}${concurrentResult.stderr}`,
    new RegExp(concurrentStored),
  )

  await writeFile(
    join(controlledRoot, '.tos-local', 'backend', 'automation-checkpoint-signing.key'),
    'too-short-test-secret\n',
  )
  const rejectedCommand = [
    "$ErrorActionPreference = 'Stop'",
    `. '${escapePowerShell(automationCheckpointKeyPath)}'`,
    `Get-OrCreate-TosLocalAutomationCheckpointSigningKey -RepoRoot '${escapePowerShell(controlledRoot)}'`,
  ].join('; ')
  const rejected = spawnSync(
    'powershell.exe',
    ['-NoProfile', '-Command', rejectedCommand],
    { encoding: 'utf8' },
  )
  assert.notEqual(rejected.status, 0)
  assert.match(rejected.stderr, /checkpoint/)
  assert.doesNotMatch(`${rejected.stdout}${rejected.stderr}`, /too-short-test-secret/)
})

test('both identity launch paths inject the Java homepage datasource from private local settings', {
  skip: process.platform !== 'win32',
}, async (context) => {
  const [orchestratedSource, standaloneSource, settingsSource] = await Promise.all([
    readFile(launcherPath, 'utf8'),
    readFile(standaloneIdentityLauncherPath, 'utf8'),
    readFile(localSettingsPath, 'utf8'),
  ])

  for (const source of [orchestratedSource, standaloneSource]) {
    assert.match(source, /local-settings\.ps1/)
    assert.match(source, /TosInsightDatasource/)
  }
  assert.match(standaloneSource, /Set-TosInsightDatasourceProcessEnvironment/)
  assert.match(settingsSource, /EnvironmentVariableTarget\]::Process/)
  assert.match(settingsSource, /TOS_INSIGHT_DATASOURCE_URL\s*=\s*"jdbc:mysql:\/\/127\.0\.0\.1:3307\/tos/)
  assert.match(settingsSource, /TOS_INSIGHT_DATASOURCE_USERNAME\s*=\s*\$username/)
  assert.match(settingsSource, /TOS_INSIGHT_DATASOURCE_PASSWORD\s*=\s*\$password/)
  assert.match(settingsSource, /TOS_INSIGHT_DATASOURCE_TENANTISOLATIONENABLED\s*=\s*"false"/)
  assert.doesNotMatch(settingsSource, /Write-(?:Host|Output).*password/i)

  const controlledRoot = await mkdtemp(join(tmpdir(), 'tos-insight-settings-'))
  context.after(() => rm(controlledRoot, { recursive: true, force: true }))
  const configurationDirectory = join(controlledRoot, '.tos-local', 'config')
  await mkdir(configurationDirectory, { recursive: true })
  await writeFile(join(configurationDirectory, 'backend-settings.yaml'), [
    'database:',
    '  mysql:',
    '    host: "127.0.0.1"',
    '    port: 3307',
    '    database: "tos"',
    '    username: "tos_app"',
    '    password: "test-only-insight-password"',
    '',
  ].join('\n'))

  const escapePowerShell = (value) => value.replaceAll("'", "''")
  const command = [
    `. '${escapePowerShell(localSettingsPath)}'`,
    `$values = Get-TosInsightDatasourceEnvironment -RepoRoot '${escapePowerShell(controlledRoot)}'`,
    'Write-Output (($values.Keys | Sort-Object) -join ",")',
  ].join('; ')
  const result = spawnSync('powershell.exe', ['-NoProfile', '-Command', command], { encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /TOS_INSIGHT_DATASOURCE_PASSWORD/)
  assert.doesNotMatch(`${result.stdout}${result.stderr}`, /test-only-insight-password/)

  const childEnvironmentCommand = [
    `. '${escapePowerShell(localSettingsPath)}'`,
    '$startInfo = New-Object System.Diagnostics.ProcessStartInfo',
    '$startInfo.UseShellExecute = $false',
    `Set-TosInsightDatasourceChildEnvironment -RepoRoot '${escapePowerShell(controlledRoot)}' -TargetEnvironment $startInfo.Environment`,
    'Write-Output (($startInfo.Environment.Keys | Where-Object { $_ -like "TOS_INSIGHT_DATASOURCE_*" } | Sort-Object) -join ",")',
  ].join('; ')
  const childEnvironmentResult = spawnSync(
    'powershell.exe',
    ['-NoProfile', '-Command', childEnvironmentCommand],
    { encoding: 'utf8' },
  )
  assert.equal(childEnvironmentResult.status, 0, childEnvironmentResult.stderr)
  assert.match(childEnvironmentResult.stdout, /TOS_INSIGHT_DATASOURCE_PASSWORD/)
  assert.doesNotMatch(
    `${childEnvironmentResult.stdout}${childEnvironmentResult.stderr}`,
    /test-only-insight-password/,
  )
})

test('local backend preserves validated private process history archive configuration', {
  skip: process.platform !== 'win32',
}, async (context) => {
  const controlledRoot = await mkdtemp(join(tmpdir(), 'tos-process-history-config-'))
  context.after(() => rm(controlledRoot, { recursive: true, force: true }))
  const configurationDirectory = join(controlledRoot, '.tos-local', 'config')
  await mkdir(configurationDirectory, { recursive: true })

  const escapePowerShell = (value) => value.replaceAll("'", "''")
  const privatePath = join(configurationDirectory, 'process-history-archive.env')
  const readCommand = (path) => [
    "$ErrorActionPreference = 'Stop'",
    `. '${escapePowerShell(localSettingsPath)}'`,
    `$values = Read-TosLocalProcessHistoryArchiveEnvironment -Path '${escapePowerShell(path)}'`,
    '$startInfo = New-Object System.Diagnostics.ProcessStartInfo',
    'Set-TosLocalProcessHistoryArchiveEnvironment -TargetEnvironment $startInfo.Environment -Values $values',
    '$mode = Get-TosLocalProcessHistoryArchiveModeLabel -Values $values',
    'Write-Output "$mode|$($startInfo.Environment.ContainsKey(\"TOS_PROCESS_HISTORY_ARCHIVE_URL\"))|$($startInfo.Environment[\"TOS_PROCESS_HISTORY_ARCHIVE_WRITER_ID\"])"',
  ].join('; ')

  const missing = spawnSync(
    'powershell.exe',
    ['-NoProfile', '-Command', readCommand(privatePath)],
    {
      encoding: 'utf8',
      env: {
        ...process.env,
        TOS_PROCESS_HISTORY_ARCHIVE_URL: 'https://ignored-process-environment.example/result-files',
        TOS_PROCESS_HISTORY_ARCHIVE_TOKEN: 'ignored-process-environment-token',
      },
    },
  )
  assert.equal(missing.status, 0, missing.stderr)
  assert.equal(missing.stdout.trim(), 'disabled|False|')
  assert.doesNotMatch(
    `${missing.stdout}${missing.stderr}`,
    /ignored-process-environment/,
  )

  await writeFile(privatePath, [
    'TOS_PROCESS_HISTORY_ARCHIVE_MODE=remote',
    'TOS_PROCESS_HISTORY_ARCHIVE_URL=https://history.example.test/tos/desktop-api/api/process-history/result-files',
    'TOS_PROCESS_HISTORY_ARCHIVE_WRITER_ID=local-development',
    'TOS_PROCESS_HISTORY_ARCHIVE_TOKEN=test-only-private-archive-token',
    '',
  ].join('\n'))
  const configured = spawnSync(
    'powershell.exe',
    ['-NoProfile', '-Command', readCommand(privatePath)],
    { encoding: 'utf8' },
  )
  assert.equal(configured.status, 0, configured.stderr)
  assert.equal(configured.stdout.trim(), 'remote|True|local-development')
  assert.doesNotMatch(`${configured.stdout}${configured.stderr}`, /test-only-private-archive-token/)

  await writeFile(privatePath, [
    'TOS_PROCESS_HISTORY_ARCHIVE_MODE=remote',
    'TOS_PROCESS_HISTORY_ARCHIVE_URL=http://history.example.test/api/process-history/result-files',
    'TOS_PROCESS_HISTORY_ARCHIVE_WRITER_ID=local-development',
    'TOS_PROCESS_HISTORY_ARCHIVE_TOKEN=must-not-leak',
    '',
  ].join('\n'))
  const degraded = spawnSync(
    'powershell.exe',
    ['-NoProfile', '-Command', readCommand(privatePath)],
    { encoding: 'utf8' },
  )
  assert.equal(degraded.status, 0, degraded.stderr)
  assert.equal(
    degraded.stdout.trim(),
    'remote waiting_config (invalid private configuration ignored)|False|',
  )
  assert.doesNotMatch(`${degraded.stdout}${degraded.stderr}`, /must-not-leak|history\.example\.test/)

  await writeFile(privatePath, [
    'TOS_PROCESS_HISTORY_ARCHIVE_MODE=remote',
    'this line is malformed and must not block startup',
    'TOS_PROCESS_HISTORY_ARCHIVE_TOKEN=another-secret',
    '',
  ].join('\n'))
  const malformed = spawnSync(
    'powershell.exe',
    ['-NoProfile', '-Command', readCommand(privatePath)],
    { encoding: 'utf8' },
  )
  assert.equal(malformed.status, 0, malformed.stderr)
  assert.equal(
    malformed.stdout.trim(),
    'remote waiting_config (invalid private configuration ignored)|False|',
  )
  assert.doesNotMatch(`${malformed.stdout}${malformed.stderr}`, /another-secret|malformed/)

  const [launcher, localSettings] = await Promise.all([
    readFile(launcherPath, 'utf8'),
    readFile(localSettingsPath, 'utf8'),
  ])
  assert.match(localSettings, /process-history-archive\.env/)
  assert.match(launcher, /Set-TosLocalProcessHistoryArchiveEnvironment/)
  assert.match(launcher, /nameText -in \$script:TosProcessHistoryArchiveEnvironmentNames/)
  assert.doesNotMatch(launcher, /TOS_PROCESS_HISTORY_ARCHIVE_URL"]\s*=\s*""/)
})

test('identity launchers validate private QQ SMTP without duplicating its credentials into process overrides', async () => {
  const [orchestratedSource, standaloneSource] = await Promise.all([
    readFile(launcherPath, 'utf8'),
    readFile(standaloneIdentityLauncherPath, 'utf8'),
  ])

  assert.match(orchestratedSource, /Get-ConfiguredDevelopmentSmtp/)
  assert.doesNotMatch(orchestratedSource, /Set-TosDevelopmentSmtpEnvironment/)
  assert.match(standaloneSource, /Get-TosDevelopmentSmtpConfiguration/)
  assert.doesNotMatch(standaloneSource, /Set-TosDevelopmentSmtpEnvironment/)
  assert.doesNotMatch(standaloneSource, /SPRING_MAIL_PASSWORD/)
})

test('local database setup seeds five idempotent factory options without adding production migrations', async () => {
  const source = await readFile(databaseSetupPath, 'utf8')
  const matches = source.match(/'40000000-0000-0000-0000-00000000000[1-5]'/g) ?? []

  assert.equal(new Set(matches).size, 5)
  assert.match(source, /function Ensure-LocalFactoryTestTenants/)
  assert.match(source, /ON DUPLICATE KEY UPDATE/)
  assert.match(source, /tenant_type = 'FACTORY'/)
  assert.match(source, /tenant_code LIKE 'TEST-%-FACTORY'/)
  assert.equal((source.match(/CONVERT\(0x[A-F0-9]+ USING utf8mb4\)/g) ?? []).length, 5)
  assert.doesNotMatch(source, /^"@\s*\|/m)
  assert.match(source, /TOS_IDENTITY_CLOUD_DRIVE_URL = "http:\/\/localhost:15212\/tos\/cloudreve\/"/)
  assert.match(source, /Join-Path \$env:JAVA_HOME "bin\\java\.exe"/)
  assert.match(source, /Start-Process -FilePath \$javaExecutable/)
})

test('local database setup table allowlist matches the current Python application DDL', async () => {
  const [setupSource, mysqlStoreSource, scheduleStoreSource] = await Promise.all([
    readFile(databaseSetupPath, 'utf8'),
    readFile(mysqlStorePath, 'utf8'),
    readFile(ticketOwnerScheduleStorePath, 'utf8'),
  ])
  const expectedBlock = setupSource.match(/\$expectedTosTables = @\(([\s\S]*?)\n\)/)
  assert.ok(expectedBlock, 'local setup expected table list must remain explicit')
  const expectedTables = [...expectedBlock[1].matchAll(/"([a-z0-9_]+)"/g)]
    .map((match) => match[1])
    .sort()
  const ddlTables = [...`${mysqlStoreSource}\n${scheduleStoreSource}`.matchAll(
    /CREATE TABLE IF NOT EXISTS ([a-z0-9_]+)/g,
  )]
    .map((match) => match[1])
    .sort()

  assert.deepEqual(expectedTables, ddlTables)
})

test('local database setup identity table allowlist matches the current Flyway DDL', async () => {
  const setupSource = await readFile(databaseSetupPath, 'utf8')
  const migrationNames = (await readdir(identityMigrationDirectory))
    .filter((name) => /^V\d+__.*\.sql$/.test(name))
    .sort()
  const migrationSources = await Promise.all(migrationNames.map((name) => (
    readFile(join(identityMigrationDirectory, name), 'utf8')
  )))
  const expectedBlock = setupSource.match(/\$expectedIdentityTables = @\(([\s\S]*?)\n\)/)
  assert.ok(expectedBlock, 'local setup identity table list must remain explicit')
  const expectedTables = [...expectedBlock[1].matchAll(/"([a-z0-9_]+)"/g)]
    .map((match) => match[1])
    .sort()
  const ddlTables = [
    'flyway_schema_history',
    ...[...migrationSources.join('\n').matchAll(/CREATE TABLE(?: IF NOT EXISTS)? ([a-z0-9_]+)/g)]
      .map((match) => match[1]),
  ].sort()

  assert.deepEqual(expectedTables, ddlTables)
})

test('Run Observer local wiring is enabled by default with an explicit opt-out', async () => {
  const [launcher, stopScript, example, rootPackageSource] = await Promise.all([
    readFile(launcherPath, 'utf8'),
    readFile(stopOwnedServicePath, 'utf8'),
    readFile(runObserverExamplePath, 'utf8'),
    readFile(rootPackagePath, 'utf8'),
  ])
  const rootPackage = JSON.parse(rootPackageSource)

  assert.match(launcher, /\[switch\]\$EnableRunObserver/)
  assert.match(launcher, /\[switch\]\$DisableRunObserver/)
  assert.match(launcher, /\$EnableRunObserver = -not \$DisableRunObserver/)
  assert.match(launcher, /if \(\$IncludeRunObserver\) \{ \$services \+= "observer" \}/)
  assert.match(launcher, /if \(\$EnableRunObserver\) \{\s*\$observerEnvironment = Read-TosLocalRunObserverEnvironmentFile/)
  assert.match(launcher, /Set-TosBackendRunObserverEnvironment/)
  assert.match(launcher, /"observer"[\s\S]*"backend"/)
  assert.match(rootPackage.scripts['dev:services:observer'], /-EnableRunObserver$/)
  assert.match(rootPackage.scripts['dev:services'], /start-local-services\.ps1$/)
  assert.match(rootPackage.scripts['dev:services:no-observer'], /-DisableRunObserver$/)
  assert.match(stopScript, /ValidateSet\("backend", "smtp", "identity", "observer"\)/)
  assert.match(stopScript, /"observer" \{ 8090 \}/)
  assert.match(stopScript, /uvicorn\\s\+app\\\.main:app/)
  assert.match(example, /RUN_OBSERVER_INGEST_TOKEN=replace-/)
  assert.match(example, /RUN_OBSERVER_INTERNAL_TOKEN=replace-/)
  assert.match(example, /RUN_OBSERVER_SOURCE_AGENT_TOKEN=replace-/)
  assert.doesNotMatch(example, /^RUN_OBSERVER_(?:INGEST|INTERNAL|SOURCE_AGENT)_TOKEN=(?!replace-).{32,}$/m)
  assert.match(
    await readFile(runObserverLocalPath, 'utf8'),
    /GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, ALTER, DROP, INDEX, REFERENCES, CREATE TEMPORARY TABLES ON tos_run_observer\.\*/,
  )
})

test('Run Observer private config generates distinct secrets and backend injection without exposing them', {
  skip: process.platform !== 'win32',
}, async (context) => {
  const controlledRoot = await mkdtemp(join(tmpdir(), 'tos-local-observer-'))
  context.after(() => rm(controlledRoot, { recursive: true, force: true }))
  const escapePowerShell = (value) => value.replaceAll("'", "''")
  const command = [
    `. '${escapePowerShell(runObserverLocalPath)}'`,
    `$path = Get-TosLocalRunObserverEnvironmentPath -RepoRoot '${escapePowerShell(controlledRoot)}'`,
    '$values = New-TosLocalRunObserverEnvironmentFile -Path $path',
    '$target = @{}',
    'Set-TosBackendRunObserverEnvironment -TargetEnvironment $target -Values $values',
    '$tokens = @($target.RUN_OBSERVER_INGEST_TOKEN, $target.RUN_OBSERVER_INTERNAL_TOKEN, $target.RUN_OBSERVER_SOURCE_AGENT_TOKEN)',
    'Write-Output (($target.Keys | Sort-Object) -join ",")',
    'Write-Output "distinct=$(@($tokens | Sort-Object -Unique).Count);minimum=$(@($tokens | Where-Object { $_.Length -ge 32 }).Count);url=$($target.RUN_OBSERVER_URL)"',
  ].join('; ')
  const result = spawnSync('powershell.exe', ['-NoProfile', '-Command', command], { encoding: 'utf8' })

  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /RUN_OBSERVER_INGEST_TOKEN/)
  assert.match(result.stdout, /RUN_OBSERVER_INTERNAL_TOKEN/)
  assert.match(result.stdout, /RUN_OBSERVER_SOURCE_AGENT_TOKEN/)
  assert.match(result.stdout, /distinct=3;minimum=3;url=http:\/\/127\.0\.0\.1:8090/)
  const privateSource = await readFile(join(controlledRoot, '.tos-local', 'config', 'run-observer.env'), 'utf8')
  for (const line of privateSource.split(/\r?\n/)) {
    const separator = line.indexOf('=')
    const name = separator > 0 ? line.slice(0, separator) : ''
    if (/(?:TOKEN|PASSWORD|KEY)$/.test(name)) {
      const value = line.slice(separator + 1)
      assert.doesNotMatch(`${result.stdout}${result.stderr}`, new RegExp(value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
    }
  }
})

test('Run Observer environment helpers accept the Windows ProcessStartInfo adapter', {
  skip: process.platform !== 'win32',
}, () => {
  const escapePowerShell = (value) => value.replaceAll("'", "''")
  const command = [
    `. '${escapePowerShell(runObserverLocalPath)}'`,
    '$startInfo = New-Object System.Diagnostics.ProcessStartInfo',
    '$values = @{ RUN_OBSERVER_INGEST_TOKEN = "a"; RUN_OBSERVER_INTERNAL_TOKEN = "b"; RUN_OBSERVER_SOURCE_AGENT_TOKEN = "c" }',
    'Set-TosBackendRunObserverEnvironment -TargetEnvironment $startInfo.Environment -Values $values',
    'Write-Output $startInfo.Environment["RUN_OBSERVER_URL"]',
  ].join('; ')
  const result = spawnSync('powershell.exe', ['-NoProfile', '-Command', command], { encoding: 'utf8' })

  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /http:\/\/127\.0\.0\.1:8090/)
})

test('Run Observer startup failure rolls back only services started by the current invocation', async () => {
  const launcher = await readFile(launcherPath, 'utf8')

  assert.match(launcher, /try \{[\s\S]*Wait-ServiceReady[\s\S]*\} catch \{[\s\S]*Stop-NewlyStartedLocalService[\s\S]*throw/)
  assert.match(launcher, /\$startedServices = @\(\$serviceOrder \| Where-Object \{ \$supervisors\.ContainsKey\(\$_\) \}\)/)
  assert.match(launcher, /\[array\]::Reverse\(\$startedServices\)/)
  assert.match(launcher, /stop-owned-local-service\.ps1/)
  assert.match(launcher, /-RollbackSupervisorPid \$Supervisor\.Id/)
  assert.match(launcher, /Write-SupervisorPidRecord/)
  assert.match(launcher, /The launcher-owned backend is running without Run Observer/)
  assert.doesNotMatch(launcher, /Stop-Process\s+-Name/)
})

test('PowerShell configuration validation rejects a remote OS override without printing it', {
  skip: process.platform !== 'win32',
}, async (context) => {
  const fakeRoot = await mkdtemp(join(tmpdir(), 'tos-local-config-'))
  context.after(() => rm(fakeRoot, { recursive: true, force: true }))
  await Promise.all([
    writeFile(join(fakeRoot, 'placeholder'), ''),
    createFakeLocalConfiguration(fakeRoot),
  ])

  const cleanEnvironment = { ...process.env }
  for (const name of Object.keys(cleanEnvironment)) {
    if (/^(?:TOS|TMS|SPRING)_(?:.*(?:URL|HOST|PORT|CONFIG|APPLICATION_JSON)|SETTINGS_FILE)$/i.test(name)) {
      delete cleanEnvironment[name]
    }
  }
  const args = [
    '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', launcherPath,
    '-RepoRoot', fakeRoot, '-ValidateConfigurationOnly', '-DisableRunObserver',
  ]
  const accepted = spawnSync('powershell.exe', args, { encoding: 'utf8', env: cleanEnvironment })
  assert.equal(accepted.status, 0, accepted.stderr)

  const settingsPath = join(fakeRoot, '.tos-local', 'config', 'backend-settings.yaml')
  const validSettings = await readFile(settingsPath, 'utf8')
  await writeFile(settingsPath, validSettings.replace('username: "tos_app"', 'username: "root"'))
  const excessivePrivilege = spawnSync('powershell.exe', args, { encoding: 'utf8', env: cleanEnvironment })
  assert.notEqual(excessivePrivilege.status, 0)
  assert.match(excessivePrivilege.stderr, /tos_app/)
  await writeFile(settingsPath, validSettings)

  const identityPath = join(fakeRoot, 'tms-identity-service', '.env')
  const validIdentityEnvironment = await readFile(identityPath, 'utf8')
  await writeFile(identityPath, validIdentityEnvironment.replace('tos_identity_app', 'root'))
  const identityExcessivePrivilege = spawnSync('powershell.exe', args, { encoding: 'utf8', env: cleanEnvironment })
  assert.notEqual(identityExcessivePrivilege.status, 0)
  assert.match(identityExcessivePrivilege.stderr, /tos_identity_app/)
  await writeFile(identityPath, validIdentityEnvironment)

  await writeFile(identityPath, `${validIdentityEnvironment}spring.datasource.url=jdbc:mysql://server.example:3306/tos_identity\n`)
  const configDataOverride = spawnSync('powershell.exe', args, { encoding: 'utf8', env: cleanEnvironment })
  assert.notEqual(configDataOverride.status, 0)
  assert.match(configDataOverride.stderr, /Spring override key/)
  assert.doesNotMatch(`${configDataOverride.stdout}${configDataOverride.stderr}`, /server\.example/)
  await writeFile(identityPath, validIdentityEnvironment)

  const rejected = spawnSync('powershell.exe', args, {
    encoding: 'utf8',
    env: { ...cleanEnvironment, TOS_IDENTITY_DB_URL: 'jdbc:mysql://server.example:3306/tos_identity' },
  })
  assert.notEqual(rejected.status, 0)
  assert.match(rejected.stderr, /TOS_IDENTITY_DB_URL/)
  assert.doesNotMatch(`${rejected.stdout}${rejected.stderr}`, /server\.example/)

  const flywayOverride = spawnSync('powershell.exe', args, {
    encoding: 'utf8',
    env: { ...cleanEnvironment, SPRING_FLYWAY_URL: 'jdbc:mysql://server.example:3306/tos_identity' },
  })
  assert.notEqual(flywayOverride.status, 0)
  assert.match(flywayOverride.stderr, /SPRING_FLYWAY_URL/)
  assert.doesNotMatch(`${flywayOverride.stdout}${flywayOverride.stderr}`, /server\.example/)
})

async function createFakeLocalConfiguration(root) {
  const backendDataRoot = join(root, '.tos-local', 'data', 'backend').replaceAll('\\', '/')
  const paths = [
    join(root, 'tms-backend'),
    join(root, 'tms-backend', 'config'),
    join(root, '.tos-local', 'config'),
    join(root, 'tms-identity-service'),
  ]
  const { mkdir } = await import('node:fs/promises')
  await Promise.all(paths.map((path) => mkdir(path, { recursive: true })))
  await Promise.all([
    writeFile(join(root, 'tms-backend', 'main.py'), ''),
    writeFile(join(root, 'tms-identity-service', 'pom.xml'), ''),
    writeFile(join(root, '.tos-local', 'config', 'backend-settings.yaml'), [
      'database:',
      '  mysql:',
      '    host: "127.0.0.1"',
      '    port: 3307',
      '    database: "tos"',
      '    username: "tos_app"',
      '    password: "test-only-local-password"',
      'queue:',
      '  mode: "redis"',
      'redis:',
      '  url: "redis://127.0.0.1:6380/0"',
      'storage:',
      '  local_files:',
      '    enabled: true',
      `    root: "${backendDataRoot}"`,
      '',
    ].join('\n')),
    writeFile(join(root, 'tms-backend', 'config', 'settings.local.yaml'), [
      'database:',
      '  mysql:',
      '    host: "server.example"',
      '    port: 3306',
      '    database: "production"',
      '    username: "root"',
      '    password: "must-not-be-read"',
      '',
    ].join('\n')),
    writeFile(join(root, 'tms-identity-service', '.env'), [
      'TOS_IDENTITY_DB_URL=jdbc:mysql://127.0.0.1:3307/tos_identity?useSSL=false',
      'TOS_IDENTITY_DB_USERNAME=tos_identity_app',
      'TOS_IDENTITY_DB_PASSWORD=test-only-local-password',
      'TOS_IDENTITY_GATEWAY_SECRET=test-only-local-gateway-secret-at-least-thirty-two-characters',
      'TOS_IDENTITY_REDIS_URL=redis://127.0.0.1:6380/5',
      'TOS_IDENTITY_MINIO_ENDPOINT=http://127.0.0.1:19010',
      'TOS_IDENTITY_MINIO_ACCESS_KEY=test-avatar-user',
      'TOS_IDENTITY_MINIO_SECRET_KEY=test-avatar-secret',
      'TOS_IDENTITY_MINIO_AVATAR_BUCKET=tos-profile-assets',
      'TOS_IDENTITY_MINIO_CREATE_BUCKET=true',
      'TOS_IDENTITY_MINIO_MANAGED_LOCAL=true',
      'TOS_INSIGHT_DATASOURCE_URL=jdbc:mysql://127.0.0.1:3307/tos?useSSL=false',
      'TOS_INSIGHT_DATASOURCE_USERNAME=tos_app',
      'TOS_INSIGHT_DATASOURCE_PASSWORD=test-only-insight-password',
      'TOS_INSIGHT_DATASOURCE_TENANTISOLATIONENABLED=false',
      '',
    ].join('\n')),
  ])
}

async function sendMessage(port, message) {
  const client = await connectSmtp(port)
  await client.readResponse()
  for (const command of ['EHLO test', 'MAIL FROM:<a@test>', 'RCPT TO:<b@test>', 'DATA']) {
    client.send(command)
    await client.readResponse()
  }
  client.sendRaw(`${message}\r\n.\r\n`)
  assert.match((await client.readResponse())[0], /^250 /)
  client.send('QUIT')
  await client.readResponse()
  client.close()
}

async function connectSmtp(port) {
  const socket = createConnection({ host: '127.0.0.1', port })
  socket.setEncoding('utf8')
  await new Promise((resolveConnect, rejectConnect) => {
    socket.once('connect', resolveConnect)
    socket.once('error', rejectConnect)
  })

  let pending = ''
  const lines = []
  const waiters = []
  socket.on('data', (chunk) => {
    pending += chunk
    while (pending.includes('\n')) {
      const newline = pending.indexOf('\n')
      const line = pending.slice(0, newline).replace(/\r$/, '')
      pending = pending.slice(newline + 1)
      const waiter = waiters.shift()
      if (waiter) waiter(line)
      else lines.push(line)
    }
  })

  const nextLine = () => lines.length > 0
    ? Promise.resolve(lines.shift())
    : new Promise((resolveLine) => waiters.push(resolveLine))

  return {
    send(command) { socket.write(`${command}\r\n`) },
    sendRaw(payload) { socket.write(payload) },
    async readResponse() {
      const response = []
      const first = await nextLine()
      response.push(first)
      const code = first.slice(0, 3)
      let current = first
      while (current.startsWith(`${code}-`)) {
        current = await nextLine()
        response.push(current)
      }
      return response
    },
    close() { socket.destroy() },
  }
}
