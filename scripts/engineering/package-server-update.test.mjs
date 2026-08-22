import assert from 'node:assert/strict'
import { execFile, spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { test } from 'node:test'

import {
  buildArchiveName,
  createServerPackage,
  validateReleaseMetadata,
} from './package-server-update.mjs'

const execFileAsync = promisify(execFile)

function extractAgentPersistenceValidator(deployScript) {
  const match = deployScript.match(
    /# AGENT_PERSISTENCE_VALIDATOR_BEGIN\r?\n([\s\S]*?)\r?\n# AGENT_PERSISTENCE_VALIDATOR_END/,
  )
  assert(match, 'Agent persistence validator was not found')
  return match[1]
}

function runAgentPersistenceValidator(
  source,
  composeConfig,
  agentPersistenceDataDir = '/srv/tos/backend-data',
) {
  return spawnSync('python', ['-c', source], {
    encoding: 'utf8',
    env: {
      ...process.env,
      AGENT_PERSISTENCE_DATA_DIR: agentPersistenceDataDir,
      COMPOSE_CONFIG_JSON: JSON.stringify(composeConfig),
    },
  })
}

function isCommandAvailable(command, runCommand = spawnSync) {
  const probe = runCommand(
    command,
    ['-NoProfile', '-NonInteractive', '-Command', '$null'],
    { stdio: 'ignore' },
  )
  return probe.error?.code !== 'ENOENT'
}

function resolvePowerShellCommand({
  platform = process.platform,
  commandAvailable = isCommandAvailable,
} = {}) {
  const candidates = platform === 'win32'
    ? ['pwsh.exe', 'powershell.exe']
    : ['pwsh']
  return candidates.find((command) => commandAvailable(command)) ?? null
}

const gitInfo = {
  remote: 'http://172.16.48.208:3001/luenthai-ai/TOS.git',
  branch: 'codex/tos-ai-workflow',
  commit: '4e1c3e5b8f0d6123456789012345678901234567',
  shortSha: '4e1c3e5',
  dirty: false,
}

test('builds deterministic server archive names', () => {
  assert.equal(
    buildArchiveName({
      version: '0.9.8-beta.3.3',
      stamp: '20260612110405',
      gitShortSha: '4e1c3e5',
    }),
    'tos-server-update-v0.9.8-beta.3.3-20260612110405-4e1c3e5.tar.gz',
  )
})

test('server apply script posts release update records after deploy verification', async () => {
  const deployScript = await readFile(new URL('../server/apply-server-update.sh', import.meta.url), 'utf8')
  const backendWait = 'wait_for_command "backend API" curl -fsS http://127.0.0.1:18000/'
  const frontendWait = 'wait_for_command "frontend static site" curl -fsSI http://127.0.0.1:18080/'

  assert.match(deployScript, /api\/release-updates/)
  assert.match(deployScript, /api\/release-announcements/)
  assert.match(deployScript, /releaseUpdateRecord/)
  assert.match(deployScript, /releaseAnnouncement/)
  assert.match(deployScript, /wait_for_command\(\) \{/)
  assert.match(deployScript, /TOS_VERIFY_RETRIES:-30/)
  assert.match(deployScript, /TOS_VERIFY_DELAY:-2/)
  assert.match(deployScript, /wait_for_command "backend API" curl -fsS http:\/\/127\.0\.0\.1:18000\//)
  assert.match(deployScript, /wait_for_command "frontend static site" curl -fsSI http:\/\/127\.0\.0\.1:18080\//)
  assert.match(deployScript, /load_release_update_write_token\(\) \{/)
  assert.match(
    deployScript,
    /sudo docker exec tos-backend printenv TOS_RELEASE_UPDATE_WRITE_TOKEN/,
  )
  assert.match(deployScript, /release update write token is not configured/)
  assert.doesNotMatch(deployScript, /^curl -fsS http:\/\/127\.0\.0\.1:18000\/$/m)
  assert.doesNotMatch(deployScript, /^curl -fsSI http:\/\/127\.0\.0\.1:18080\/$/m)

  const backendWaitIndex = deployScript.indexOf(backendWait)
  const frontendWaitIndex = deployScript.indexOf(frontendWait)
  const loadTokenCallIndex = deployScript.search(/\r?\nload_release_update_write_token\r?\n/)
  const syncCallIndex = deployScript.search(/\r?\nsync_release_update_record\r?\n/)
  const announcementSyncCallIndex = deployScript.search(/\r?\nsync_release_announcement\r?\n/)

  assert(backendWaitIndex > -1)
  assert(frontendWaitIndex > -1)
  assert(loadTokenCallIndex > -1)
  assert(syncCallIndex > -1)
  assert(announcementSyncCallIndex > -1)
  assert(backendWaitIndex < syncCallIndex)
  assert(frontendWaitIndex < syncCallIndex)
  assert(backendWaitIndex < loadTokenCallIndex)
  assert(frontendWaitIndex < loadTokenCallIndex)
  assert(loadTokenCallIndex < syncCallIndex)
  assert(backendWaitIndex < announcementSyncCallIndex)
  assert(frontendWaitIndex < announcementSyncCallIndex)
})

test('server apply script replaces backend data files from the package', async () => {
  const deployScript = await readFile(new URL('../server/apply-server-update.sh', import.meta.url), 'utf8')

  assert.match(deployScript, /rm -rf .*tms-backend\/data/)
  assert.match(deployScript, /cp -a "\$SRC\/tms-backend\/data" tms-backend\//)
  assert.match(deployScript, /cp -a "\$SRC\/tms-backend\/scripts" tms-backend\//)
})

test('server apply script removes deploy-owned top-level files after backup and before copy', async () => {
  const deployScript = await readFile(new URL('../server/apply-server-update.sh', import.meta.url), 'utf8')
  const backendBackup = 'cp -a tms-backend "backups/tms-backend.$DEPLOY_ID"'
  const frontendBackup = 'cp -a tms-frontend "backups/tms-frontend.$DEPLOY_ID"'
  const versionBackup = 'cp -a app-version.json "backups/app-version.$DEPLOY_ID.json"'
  const backendRemove = [
    'rm -f \\',
    '  tms-backend/app_version.py \\',
    '  tms-backend/main.py \\',
    '  tms-backend/backend_launcher.py \\',
    '  tms-backend/requirements.txt',
  ].join('\n')
  const frontendRemove = [
    'rm -f \\',
    '  tms-frontend/index.html \\',
    '  tms-frontend/package.json \\',
    '  tms-frontend/package-lock.json \\',
    '  tms-frontend/tsconfig.json \\',
    '  tms-frontend/tsconfig.node.json \\',
    '  tms-frontend/vite.config.ts',
  ].join('\n')
  const versionRemove = 'rm -f app-version.json'

  const backendRemoveIndex = deployScript.indexOf(backendRemove)
  const frontendRemoveIndex = deployScript.indexOf(frontendRemove)
  const versionRemoveIndex = deployScript.indexOf(versionRemove)

  assert(backendRemoveIndex > deployScript.indexOf(backendBackup))
  assert(frontendRemoveIndex > deployScript.indexOf(frontendBackup))
  assert(versionRemoveIndex > deployScript.indexOf(versionBackup))
  assert(backendRemoveIndex < deployScript.indexOf('cp -a "$SRC/tms-backend/app_version.py" tms-backend/'))
  assert(frontendRemoveIndex < deployScript.indexOf('cp -a "$SRC/tms-frontend/index.html" tms-frontend/'))
  assert(versionRemoveIndex < deployScript.indexOf('cp -a "$SRC/app-version.json" ./'))

  assert.doesNotMatch(
    deployScript,
    /rm[^\n]*(Dockerfile|nginx\.conf|docker-compose\.tos\.yml|authelia|\.private|\.env|secrets)/,
  )
})

test('server apply script uses Docker cache by default with an opt-in no-cache rebuild', async () => {
  const deployScript = await readFile(new URL('../server/apply-server-update.sh', import.meta.url), 'utf8')

  assert.match(deployScript, /BUILD_ARGS=\(\)/)
  assert.match(deployScript, /if \[ "\$\{TOS_DOCKER_NO_CACHE:-0\}" = "1" \]; then/)
  assert.match(deployScript, /BUILD_ARGS\+=\(--no-cache\)/)
  assert.match(
    deployScript,
    /docker_compose build "\$\{BUILD_ARGS\[@\]\}" tos-backend tos-frontend/,
  )
  assert.doesNotMatch(deployScript, /build --no-cache tos-backend tos-frontend/)
})

test('server apply script requires and starts the Java identity service', async () => {
  const deployScript = await readFile(new URL('../server/apply-server-update.sh', import.meta.url), 'utf8')

  assert.match(deployScript, /Missing identity service source in package/)
  assert.match(deployScript, /cp -a "\$SRC\/tms-identity-service\/src" tms-identity-service\//)
  assert.match(deployScript, /cp -a "\$SRC\/tms-identity-service\/\.dockerignore" tms-identity-service\//)
  assert.match(deployScript, /grep -Fxq tos-identity <<<"\$BASE_COMPOSE_SERVICES"/)
  assert.match(deployScript, /Refusing server update: docker-compose\.tos\.yml must define the tos-identity service/)
  assert.match(deployScript, /build "\$\{BUILD_ARGS\[@\]\}" tos-identity/)
  assert.match(deployScript, /up -d tos-identity/)
  assert.match(deployScript, /wait_for_command "identity readiness" verify_local_identity_readiness/)
  assert.match(deployScript, /payload\.get\("status"\) != "UP"/)
  assert.doesNotMatch(deployScript, /IDENTITY_ENABLED/)
  assert.doesNotMatch(deployScript, /identity service was staged but not started/)
})

test('server apply script uses an explicit fail-closed Run Observer overlay gate', async () => {
  const deployScript = await readFile(new URL('../server/apply-server-update.sh', import.meta.url), 'utf8')

  assert.match(deployScript, /Missing Run Observer source in package/)
  assert.match(deployScript, /Missing Run Observer compose overlay in package/)
  assert.match(deployScript, /Missing Run Observer environment contract in package/)
  assert.match(deployScript, /TOS_RUN_OBSERVER_ENABLED:-0/)
  assert.match(deployScript, /TOS_RUN_OBSERVER_ENABLED must be exactly 0 or 1/)
  assert.match(deployScript, /TOS_RUN_OBSERVER_ENV_FILE is not set/)
  assert.match(deployScript, /Run Observer environment file does not exist/)
  assert.match(deployScript, /--env-file "\$RUN_OBSERVER_ENV_FILE"/)
  assert.match(deployScript, /run-observer-source-agent\.env/)
  assert.match(deployScript, /secrets\.token_urlsafe\(48\)/)
  assert.match(deployScript, /Generated and persisted the private Source Agent signing root/)
  assert.match(deployScript, /refusing silent rotation/)
  assert.match(deployScript, /RUN_OBSERVER_SOURCE_AGENT_ENV_ARGS=\(--env-file/)
  assert.match(deployScript, /--profile run-observer/)
  assert.match(deployScript, /-f docker-compose\.tos\.yml/)
  assert.match(deployScript, /-f "\$SRC\/deploy\/run-observer\.compose\.yml"/)
  assert.match(deployScript, /Run Observer overlay or private environment is invalid/)
  assert.match(deployScript, /RUN_OBSERVER_SERVICE=""/)
  assert.match(deployScript, /RUN_OBSERVER_SERVICE="run-observer"/)
  assert.match(deployScript, /cp -a "\$SRC\/run-observer" run-observer/)
  assert.match(deployScript, /cp -a "\$SRC\/deploy\/run-observer\.compose\.yml" deploy\/run-observer\.compose\.yml/)
  assert.match(deployScript, /cp -a "\$SRC\/deploy\/run-observer\.env\.example" deploy\/run-observer\.env\.example/)
  assert.match(deployScript, /if \[ -n "\$RUN_OBSERVER_SERVICE" \]; then/)
  assert.match(deployScript, /wait_for_command "Run Observer readiness"/)
  assert.match(deployScript, /AI monitoring will not be reported as active/)
  assert.match(deployScript, /Run Observer integration: ENABLED and readiness verified/)
  assert.match(deployScript, /Run Observer integration: DISABLED \(explicit opt-in required\)/)
  assert.doesNotMatch(deployScript, /source staged; optional Docker service is not enabled/)
})

test('Run Observer server overlay wires backend tokens and an explicit shared network', async () => {
  const overlay = await readFile(
    new URL('../../deploy/run-observer.compose.yml', import.meta.url),
    'utf8',
  )

  assert.match(overlay, /tos-backend:/)
  assert.match(overlay, /RUN_OBSERVER_URL: \$\{RUN_OBSERVER_URL:\?required\}/)
  assert.match(overlay, /RUN_OBSERVER_INGEST_TOKEN: \$\{RUN_OBSERVER_INGEST_TOKEN:\?required\}/)
  assert.match(overlay, /RUN_OBSERVER_INTERNAL_TOKEN: \$\{RUN_OBSERVER_INTERNAL_TOKEN:\?required\}/)
  assert.match(overlay, /RUN_OBSERVER_SOURCE_AGENT_TOKEN: \$\{RUN_OBSERVER_SOURCE_AGENT_TOKEN:\?required\}/)
  assert.match(overlay, /condition: service_healthy/)
  assert.match(overlay, /context: \.\/run-observer/)
  assert.match(overlay, /RUN_OBSERVER_MYSQL_HOST: \$\{RUN_OBSERVER_MYSQL_HOST:\?required\}/)
  assert.match(overlay, /RUN_OBSERVER_DOCKER_NETWORK:\?required/)
  assert.match(overlay, /external: true/)
  assert.match(overlay, /healthcheck:/)
  assert.match(overlay, /RUN_OBSERVER_SOURCE_AGENT_LEASE_SECONDS/)
  assert.match(overlay, /RUN_OBSERVER_SOURCE_AGENT_REGISTRATION_TTL_SECONDS/)
  assert.match(overlay, /RUN_OBSERVER_SOURCE_AGENT_POLL_MAX_WAIT_SECONDS/)
  assert.match(overlay, /RUN_OBSERVER_SOURCE_AGENT_MAX_ATTEMPTS/)
})

test('Run Observer environment template contains no real secret and documents every gate input', async () => {
  const environmentExample = await readFile(
    new URL('../../deploy/run-observer.env.example', import.meta.url),
    'utf8',
  )

  assert.match(environmentExample, /RUN_OBSERVER_URL=http:\/\/run-observer:8090/)
  assert.match(environmentExample, /RUN_OBSERVER_DOCKER_NETWORK=/)
  assert.match(environmentExample, /RUN_OBSERVER_INGEST_TOKEN=replace-/)
  assert.match(environmentExample, /RUN_OBSERVER_INTERNAL_TOKEN=replace-/)
  assert.match(environmentExample, /RUN_OBSERVER_SOURCE_AGENT_TOKEN=replace-/)
  assert.match(environmentExample, /RUN_OBSERVER_MYSQL_HOST=replace-/)
  assert.match(environmentExample, /RUN_OBSERVER_CONFIG_ENCRYPTION_KEY=replace-/)
  for (const line of environmentExample.split(/\r?\n/)) {
    const secretEntry = line.match(/^(RUN_OBSERVER_(?:[A-Z_]*(?:TOKEN|PASSWORD|KEY)))=(.*)$/)
    if (secretEntry) {
      assert.match(secretEntry[2], /^replace-/)
    }
  }
})

test('server apply script enforces identity and public URL preflight before changing deployed files', async () => {
  const deployScript = await readFile(new URL('../server/apply-server-update.sh', import.meta.url), 'utf8')
  const composeGateIndex = deployScript.indexOf('grep -Fxq tos-identity <<<"$BASE_COMPOSE_SERVICES"')
  const observerGateIndex = deployScript.indexOf('Run Observer overlay or private environment is invalid')
  const publicUrlGateIndex = deployScript.search(/\r?\nvalidate_public_url_contract\r?\n/)
  const firstCopyOrBackupIndex = deployScript.indexOf('mkdir -p backups .deploy_uploads/applied')

  assert.match(deployScript, /TOS_PORTAL_PUBLIC_URL/)
  assert.match(deployScript, /TOS_IDENTITY_PUBLIC_BASE_URL/)
  assert.match(deployScript, /TOS_CLOUDREVE_PUBLIC_BASE_URL/)
  assert.match(deployScript, /must use https:\/\//)
  assert.match(deployScript, /must not contain credentials/)
  assert.match(deployScript, /must not contain a query string or fragment/)
  assert.match(deployScript, /must use a hostname distinct from both TOS and identity/)
  assert(composeGateIndex > -1)
  assert(observerGateIndex > -1)
  assert(publicUrlGateIndex > -1)
  assert(firstCopyOrBackupIndex > -1)
  assert(composeGateIndex < firstCopyOrBackupIndex)
  assert(observerGateIndex < firstCopyOrBackupIndex)
  assert(publicUrlGateIndex < firstCopyOrBackupIndex)
})

test('server apply script rejects redirects and Authelia before reporting public deployment success', async () => {
  const deployScript = await readFile(new URL('../server/apply-server-update.sh', import.meta.url), 'utf8')

  assert.match(deployScript, /--proto '=https'/)
  assert.match(deployScript, /--max-redirs 0/)
  assert.match(deployScript, /if \[ "\$status" != "200" \]; then/)
  assert.match(deployScript, /grep -Eiq 'authelia'/)
  assert.match(deployScript, /wait_for_command "public TOS portal"/)
  assert.match(deployScript, /public portal did not return the TOS application shell/)
  assert.match(deployScript, /\/api\/v1\/auth\/capabilities/)
  assert.match(deployScript, /"registrationEnabled", "passwordResetEnabled"/)
  assert.match(deployScript, /wait_for_command "public Cloudreve ping"/)
  assert.match(deployScript, /\/api\/v4\/site\/ping/)
  assert.match(deployScript, /Cloudreve ping response does not match the Cloudreve v4 contract/)

  const identityStartIndex = deployScript.indexOf('up -d tos-identity')
  const readinessIndex = deployScript.indexOf('wait_for_command "identity readiness"')
  const portalProbeIndex = deployScript.indexOf('wait_for_command "public TOS portal"')
  const capabilitiesProbeIndex = deployScript.indexOf('wait_for_command "public identity capabilities"')
  const cloudreveProbeIndex = deployScript.indexOf('wait_for_command "public Cloudreve ping"')
  const successIndex = deployScript.indexOf('echo "Applied TOS server update')

  assert(identityStartIndex < readinessIndex)
  assert(readinessIndex < portalProbeIndex)
  assert(portalProbeIndex < capabilitiesProbeIndex)
  assert(capabilitiesProbeIndex < cloudreveProbeIndex)
  assert(cloudreveProbeIndex < successIndex)
})

test('Gitea main deployment script keeps source and deployment directories separate', async () => {
  const deployScript = await readFile(new URL('../server/deploy-gitea-main.sh', import.meta.url), 'utf8')

  assert.match(deployScript, /SOURCE_DIR="\$\{TOS_SOURCE_DIR:-\$HOME\/TOS-source\}"/)
  assert.match(deployScript, /DEPLOY_ROOT="\$\{TOS_DEPLOY_ROOT:-\$HOME\/TOS\}"/)
  assert.match(deployScript, /git clone --branch "\$BRANCH" "\$REMOTE_URL" "\$SOURCE_DIR"/)
  assert.match(deployScript, /git status --short/)
  assert.match(deployScript, /git pull --ff-only "\$REMOTE_NAME" "\$BRANCH"/)
  assert.doesNotMatch(deployScript, /git reset --hard/)
  assert.doesNotMatch(deployScript, /git clean -fd/)
  assert.doesNotMatch(deployScript, /cd "\$DEPLOY_ROOT"[\s\S]*git pull/)
})

test('Gitea main deployment script packages and applies the standard server update archive', async () => {
  const deployScript = await readFile(new URL('../server/deploy-gitea-main.sh', import.meta.url), 'utf8')

  assert.match(deployScript, /npm run ci:install/)
  assert.doesNotMatch(deployScript, /npm run check:quick/)
  assert.match(deployScript, /npm run test:server-package/)
  assert.match(deployScript, /if \[ "\$\{TOS_RUN_DEPLOY_TESTS:-0\}" = "1" \]; then/)
  assert.match(deployScript, /Running extended deploy tests because TOS_RUN_DEPLOY_TESTS=1/)
  assert.match(deployScript, /Skipping extended deploy tests because TOS_RUN_DEPLOY_TESTS!=1/)
  assert.match(deployScript, /npm --prefix tms-frontend run typecheck/)
  assert.match(deployScript, /npm --prefix tms-frontend run test/)
  assert.match(deployScript, /\$\{PYTHON:-python3\} -m unittest discover tests\/ -v/)
  assert.match(deployScript, /npm run server:package:dry-run/)
  assert.match(deployScript, /npm run server:package/)
  assert.match(deployScript, /deploy\/apply-server-update\.sh/)
  assert.match(deployScript, /TOS_PORTAL_PUBLIC_URL/)
  assert.match(deployScript, /TOS_IDENTITY_PUBLIC_BASE_URL/)
  assert.match(deployScript, /TOS_CLOUDREVE_PUBLIC_BASE_URL/)
  assert.match(deployScript, /Missing required non-sensitive deployment URL/)
  assert.match(deployScript, /wait_for_command\(\) \{/)
  assert.match(deployScript, /TOS_VERIFY_RETRIES:-30/)
  assert.match(deployScript, /wait_for_command "backend API" curl -fsS http:\/\/127\.0\.0\.1:18000\//)
  assert.match(deployScript, /wait_for_command "frontend static site" curl -fsSI http:\/\/127\.0\.0\.1:18080\//)
})

test('Beijing deployment rejects missing Agent data directory and mount, and accepts valid compose config', async () => {
  const deployScript = await readFile(
    new URL('../server/deploy-beijing-from-local.ps1.txt', import.meta.url),
    'utf8',
  )
  const validator = extractAgentPersistenceValidator(deployScript)
  const missingDataDirectory = runAgentPersistenceValidator(validator, {
    services: {
      'tos-backend': {
        environment: {},
        volumes: [{ type: 'bind', source: '/srv/tos/backend-data', target: '/app/backend-data' }],
      },
    },
  })
  assert.notEqual(missingDataDirectory.status, 0)
  assert.match(missingDataDirectory.stderr, /Agent data persistence preflight failed/)

  const missingMount = runAgentPersistenceValidator(validator, {
    services: {
      'tos-backend': {
        environment: { TMS_BACKEND_DATA_DIR: '/app/backend-data' },
        volumes: [],
      },
    },
  })
  assert.notEqual(missingMount.status, 0)
  assert.match(missingMount.stderr, /Agent data persistence preflight failed/)

  const namedVolume = runAgentPersistenceValidator(validator, {
    services: {
      'tos-backend': {
        environment: { TMS_BACKEND_DATA_DIR: '/app/backend-data' },
        volumes: [{ type: 'volume', source: 'agent-data', target: '/app/backend-data' }],
      },
    },
  })
  assert.notEqual(namedVolume.status, 0)
  assert.match(namedVolume.stderr, /Agent data persistence preflight failed/)

  const wrongSource = runAgentPersistenceValidator(validator, {
    services: {
      'tos-backend': {
        environment: { TMS_BACKEND_DATA_DIR: '/app/backend-data' },
        volumes: [{ type: 'bind', source: '/srv/tos/other-data', target: '/app/backend-data' }],
      },
    },
  })
  assert.notEqual(wrongSource.status, 0)
  assert.match(wrongSource.stderr, /Agent data persistence preflight failed/)

  const equivalentNormalizedPath = runAgentPersistenceValidator(
    validator,
    {
      services: {
        'tos-backend': {
          environment: { TMS_BACKEND_DATA_DIR: '/app/backend-data' },
          volumes: [{ type: 'bind', source: '/srv/tos/backend-data', target: '/app/backend-data' }],
        },
      },
    },
    '/srv/tos/runtime/../backend-data/',
  )
  assert.equal(equivalentNormalizedPath.status, 0, equivalentNormalizedPath.stderr)

  const valid = runAgentPersistenceValidator(validator, {
    services: {
      'tos-backend': {
        environment: { TMS_BACKEND_DATA_DIR: '/app/backend-data' },
        volumes: [{ type: 'bind', source: '/srv/tos/backend-data', target: '/app/backend-data' }],
      },
    },
  })
  assert.equal(valid.status, 0, valid.stderr)
})

test('local Beijing deployment script packages, uploads, and applies the standard server update archive', async () => {
  const deployScript = await readFile(new URL('../server/deploy-beijing-from-local.ps1.txt', import.meta.url), 'utf8')
  const deployWrapper = await readFile(new URL('../server/run-deploy-beijing-from-local.mjs', import.meta.url), 'utf8')
  const packageJson = JSON.parse(await readFile(new URL('../../package.json', import.meta.url), 'utf8'))

  assert.equal(
    packageJson.scripts['server:deploy:beijing'],
    'node scripts/server/run-deploy-beijing-from-local.mjs',
  )
  assert.match(deployWrapper, /spawn\(/)
  assert.match(deployWrapper, /spawnSync\('where\.exe', \['pwsh\.exe'\]/)
  assert.match(deployWrapper, /pwshLookup\.status === 0 \? 'pwsh\.exe' : 'powershell\.exe'/)
  assert.match(deployWrapper, /deploy-beijing-from-local\.ps1\.txt/)
  assert.match(deployWrapper, /readFileSync\(deployScriptPath, 'utf8'\)/)
  assert.match(deployWrapper, /function parseDeployArguments\(args\)/)
  assert.match(deployWrapper, /Unknown deployment argument/)
  assert.match(deployWrapper, /\$deployParameters\[\$property\.Name\] = \$property\.Value/)
  assert.match(deployWrapper, /'-NoProfile'/)
  assert.match(deployWrapper, /\[Console\]::In\.ReadToEnd\(\)/)
  assert.match(deployWrapper, /TOS_DEPLOY_REPO_ROOT/)
  assert.match(deployWrapper, /stdio: \['pipe', 'inherit', 'inherit'\]/)
  assert.match(deployWrapper, /child\.stdin\.end\(deployScriptSource\)/)
  assert.match(deployScript, /\$env:TOS_DEPLOY_REPO_ROOT/)
  assert.match(deployScript, /"fetch", "gitea", "main", "--prune"/)
  assert.match(deployScript, /"merge", "--ff-only", "gitea\/main"/)
  assert.match(deployScript, /"run", "test:server-package"/)
  assert.match(deployScript, /"run", "server:package:dry-run"/)
  assert.match(deployScript, /"run", "server:package"/)
  assert.match(deployScript, /tos-server-update-\*\.tar\.gz/)
  assert.match(deployScript, /\$RemoteSourceDir = "\/home\/tosadmin\/TOS-source"/)
  assert.match(deployScript, /\$remoteReleaseDir = "\$RemoteSourceDir\/release\/server"/)
  assert.match(deployScript, /\$RemoteDeployDir = "\/home\/tosadmin\/TOS"/)
  assert.match(deployScript, /\$remoteUploadsDir = "\$RemoteDeployDir\/.deploy_uploads"/)
  assert.match(deployScript, /scp/)
  assert.match(deployScript, /ssh/)
  assert.match(deployScript, /deploy\/apply-server-update\.sh/)
  assert.match(deployScript, /TOS_DOCKER_NO_CACHE/)
  assert.match(deployScript, /Get-RequiredProcessEnvironmentValue/)
  assert.match(deployScript, /TOS_PORTAL_PUBLIC_URL/)
  assert.match(deployScript, /TOS_IDENTITY_PUBLIC_BASE_URL/)
  assert.match(deployScript, /TOS_CLOUDREVE_PUBLIC_BASE_URL/)
  assert.match(deployScript, /ConvertTo-Utf8Base64/)
  assert.match(deployScript, /base64 --decode/)
  assert.match(deployScript, /http:\/\/127\.0\.0\.1\/tos\/desktop-api\/health/)
  assert.match(deployScript, /http:\/\/127\.0\.0\.1\/tos\//)
  assert.match(deployScript, /\$normalizedInputText = \$InputText -replace "`r`n\?", "`n"/)
  assert.match(deployScript, /function Invoke-RemoteBashScript/)
  assert.match(deployScript, /\$scriptFilePath = \[System\.IO\.Path\]::GetFullPath\(\$scriptFile\.FullName\)/)
  assert.match(deployScript, /\$tempRoot = \[System\.IO\.Path\]::GetFullPath\(\[System\.IO\.Path\]::GetTempPath\(\)\)/)
  assert.match(deployScript, /Invoke-External -File ssh -Arguments \(@\("-n", \$RemoteTarget, "bash", \$remoteScriptPath\) \+ \$Arguments\)/)
  assert.match(deployScript, /& ssh -n \$RemoteTarget rm -f \$remoteScriptPath/)
  assert.match(deployScript, /Invoke-RemoteBashScript -RemoteTarget \$remoteTarget -ScriptText \$prepareRemoteScript/)
  assert.match(deployScript, /Invoke-RemoteBashScript -RemoteTarget \$remoteTarget -ScriptText \$applyRemoteScript/)
  assert.doesNotMatch(deployScript, /Get-Content -Raw -Encoding UTF8[^\r\n]*\| & \$File @Arguments/)
  assert.doesNotMatch(deployScript, /Remove-Item -LiteralPath \$scriptFile\.FullName/)
  assert.doesNotMatch(deployScript, /Remove-Item -LiteralPath \$scriptFilePath/)
  assert.doesNotMatch(deployScript, /"type"/)
  assert.doesNotMatch(deployScript, /"\|"/)
  assert.doesNotMatch(deployScript, /cmd\.exe/)
  assert.doesNotMatch(deployScript, /-InputText \$prepareRemoteScript/)
  assert.doesNotMatch(deployScript, /-InputText \$applyRemoteScript/)
  assert.doesNotMatch(deployScript, /\$InputText \| & \$File @Arguments/)
  assert.doesNotMatch(deployScript, /deploy-to-beijing\.sh/)
  assert.doesNotMatch(deployScript, /git pull/)
})

test('PowerShell runtime resolution returns null when pwsh is unavailable on Linux', () => {
  const powershell = resolvePowerShellCommand({
    platform: 'linux',
    commandAvailable: () => false,
  })

  assert.equal(powershell, null)
})

test('PowerShell availability only rejects a missing executable', () => {
  assert.equal(isCommandAvailable('pwsh', () => ({
    error: { code: 'ENOENT' },
  })), false)
  assert.equal(isCommandAvailable('pwsh', () => ({
    status: 1,
  })), true)
})

test('PowerShell runtime resolution prefers pwsh and falls back on Windows', () => {
  assert.equal(resolvePowerShellCommand({
    platform: 'win32',
    commandAvailable: (command) => command === 'pwsh.exe',
  }), 'pwsh.exe')
  assert.equal(resolvePowerShellCommand({
    platform: 'win32',
    commandAvailable: (command) => command === 'powershell.exe',
  }), 'powershell.exe')
})

test('Beijing deployment temp files work through the Node to PowerShell boundary', async (testContext) => {
  const powershell = resolvePowerShellCommand()
  if (!powershell) {
    testContext.skip('PowerShell runtime is not available on this platform.')
    return
  }

  const deployScriptPath = fileURLToPath(
    new URL('../server/deploy-beijing-from-local.ps1.txt', import.meta.url),
  )
  const runtimeCheck = String.raw`
$tokens = $null
$parseErrors = $null
$scriptAst = [System.Management.Automation.Language.Parser]::ParseFile(
  $env:TOS_DEPLOY_SCRIPT_PATH,
  [ref]$tokens,
  [ref]$parseErrors
)
if ($parseErrors.Count -gt 0) {
  throw "Deployment script could not be parsed."
}

$functionAst = $scriptAst.Find({
  param($node)
  $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and
    $node.Name -eq "New-Utf8NoBomTemporaryFile"
}, $true)
if ($null -eq $functionAst) {
  throw "Temporary file helper was not found."
}

Invoke-Expression $functionAst.Extent.Text
$inputText = [string]::Concat("line1", [char]13, [char]10, "line2")
$expectedText = [string]::Concat("line1", [char]10, "line2")
$temporaryFile = New-Utf8NoBomTemporaryFile -InputText $inputText
try {
  $content = [System.IO.File]::ReadAllText($temporaryFile.FullName)
  if ($content -ne $expectedText) {
    throw "Temporary file content was not normalized."
  }

  $bytes = [System.IO.File]::ReadAllBytes($temporaryFile.FullName)
  if ($bytes.Length -ge 3 -and $bytes[0] -eq 0xEF -and $bytes[1] -eq 0xBB -and $bytes[2] -eq 0xBF) {
    throw "Temporary file contains a UTF-8 BOM."
  }

  Write-Output "TEMP_FILE_OK"
} finally {
  Remove-Item -LiteralPath $temporaryFile.FullName -Force
}
`

  const { stdout, stderr } = await execFileAsync(
    powershell,
    ['-NoProfile', '-Command', runtimeCheck],
    {
      env: {
        ...process.env,
        TOS_DEPLOY_SCRIPT_PATH: deployScriptPath,
      },
    },
  )

  assert.match(stdout, /TEMP_FILE_OK/)
  assert.equal(stderr.trim(), '')
})

test('server package frontend build uses the real npm CLI instead of local npm shims', async () => {
  const packageScript = await readFile(new URL('./package-server-update.mjs', import.meta.url), 'utf8')

  assert.match(packageScript, /function resolveNpmCli\(\)/)
  assert.match(packageScript, /process\.env\.npm_execpath/)
  assert.match(packageScript, /node_modules', 'npm', 'bin', 'npm-cli\.js'/)
  assert.match(packageScript, /runCommand\(process\.execPath, \[npmCli, '--prefix', 'tms-frontend', 'run', 'build'\]/)
  assert.doesNotMatch(packageScript, /process\.platform === 'win32' \? 'npm\.cmd' : 'npm'/)
  assert.doesNotMatch(packageScript, /runCommand\(npmBin, \['--prefix', 'tms-frontend', 'run', 'build'\]/)
})

test('rejects release notes that are not synced to the app version', async () => {
  const root = await createFixture({
    appVersion: '0.9.8-beta.3.3',
    releaseVersion: '0.9.8-beta.3.2',
  })

  await assert.rejects(
    () => validateReleaseMetadata(root),
    /releaseNotes\.json version mismatch/,
  )
})

test('accepts module-scoped release notes for batched popup summaries', async () => {
  const root = await createFixture()
  await writeJson(join(root, 'tms-frontend', 'src', 'shared', 'version', 'releaseNotes.json'), {
    version: '0.9.8-beta.3.3',
    date: '2026-06-12',
    noticeId: '2026-06-12-batch',
    showPopup: true,
    added: [],
    improved: [],
    fixed: [],
    modules: [
      {
        name: 'iPlex 双表核对',
        fixed: ['总计行不再写公式。'],
      },
      {
        name: 'Work Sales',
        improved: ['合并导出流程。'],
      },
    ],
  })

  const metadata = await validateReleaseMetadata(root)
  assert.equal(metadata.releaseNotes.modules.length, 2)

  const plan = await createServerPackage({
    repoRoot: root,
    dryRun: true,
    gitInfo: { ...gitInfo, subject: 'feat: 批量发布更新' },
    now: new Date('2026-06-12T03:04:05.000Z'),
  })
  assert.match(plan.releaseUpdateRecord.description, /iPlex 双表核对：修复：总计行不再写公式/)
  assert.match(plan.releaseUpdateRecord.description, /Work Sales：优化：合并导出流程/)
})

test('uses the semantic-release manifest as the server release update source when present', async () => {
  const root = await createFixture()
  await writeJson(join(root, 'tms-frontend', 'src', 'shared', 'version', 'releaseManifest.json'), {
    version: '0.9.8-beta.3.3',
    tag: 'v0.9.8-beta.3.3',
    gitSha: 'abc123semanticrelease',
    releaseDate: '2026-06-13',
    channel: 'beta.3',
    releaseNotes: {
      version: '0.9.8-beta.3.3',
      date: '2026-06-13',
      added: ['Add version manifest'],
      improved: [],
      fixed: ['Fix release record source'],
      modules: [],
    },
    announcement: {
      noticeId: 'v0.9.8-beta.3.3',
      version: '0.9.8-beta.3.3',
      releaseDate: '2026-06-13',
      showPopup: true,
      level: 'feature',
      title: 'Release v0.9.8-beta.3.3',
      groups: [
        { title: 'Added', icon: 'sparkles', items: ['Add version manifest'] },
      ],
    },
    artifacts: {
      serverPackage: null,
      desktopInstaller: null,
      desktopFullInstaller: null,
      automationHelper: null,
    },
  })

  const plan = await createServerPackage({
    repoRoot: root,
    dryRun: true,
    gitInfo: { ...gitInfo, subject: 'fix: local deploy follow-up', author: 'Deploy Bot' },
    now: new Date('2026-06-12T03:04:05.000Z'),
  })

  assert.equal(plan.releaseManifest.version, '0.9.8-beta.3.3')
  assert.equal(plan.releaseUpdateRecord.recordKey, 'release-v0.9.8-beta.3.3')
  assert.equal(plan.releaseUpdateRecord.version, '0.9.8-beta.3.3')
  assert.equal(plan.releaseUpdateRecord.releaseDate, '2026-06-13')
  assert.equal(plan.releaseUpdateRecord.pageName, 'Version Release')
  assert.equal(plan.releaseUpdateRecord.title, 'Release v0.9.8-beta.3.3')
  assert.equal(plan.releaseUpdateRecord.createdBy, 'release:semantic-release')
  assert.match(plan.releaseUpdateRecord.description, /Add version manifest/)
  assert.match(plan.releaseUpdateRecord.description, /abc123semanticrelease/)
  assert.deepEqual(plan.releaseAnnouncement, {
    noticeId: 'v0.9.8-beta.3.3',
    version: '0.9.8-beta.3.3',
    releaseDate: '2026-06-13',
    showPopup: true,
    level: 'feature',
    title: 'Release v0.9.8-beta.3.3',
    groups: [
      { title: 'Added', icon: 'sparkles', items: ['Add version manifest'] },
    ],
  })
})

test('dry-run reports package plan without requiring a clean worktree', async () => {
  const root = await createFixture()
  const plan = await createServerPackage({
    repoRoot: root,
    dryRun: true,
    gitInfo: { ...gitInfo, dirty: true },
    now: new Date('2026-06-12T03:04:05.000Z'),
  })

  assert.equal(plan.version, '0.9.8-beta.3.3')
  assert.equal(plan.gitDirty, true)
  assert.equal(plan.archivePath, null)
  assert.equal(plan.archiveName, 'tos-server-update-v0.9.8-beta.3.3-20260612110405-4e1c3e5.tar.gz')
})

test('dry-run records Gitea origin remote in server source checkouts', async () => {
  const root = await createFixture()
  const giteaUrl = 'http://172.16.48.208:3001/luenthai-ai/TOS.git'

  await execFileAsync('git', ['init'], { cwd: root })
  await execFileAsync('git', ['config', 'user.email', 'test@example.com'], { cwd: root })
  await execFileAsync('git', ['config', 'user.name', 'Test User'], { cwd: root })
  await execFileAsync('git', ['config', 'core.autocrlf', 'false'], { cwd: root })
  await execFileAsync('git', ['add', '.'], { cwd: root })
  await execFileAsync('git', ['commit', '-m', 'feat: server deploy'], { cwd: root })
  await execFileAsync('git', ['branch', '-M', 'main'], { cwd: root })
  await execFileAsync('git', ['remote', 'add', 'origin', giteaUrl], { cwd: root })

  const plan = await createServerPackage({
    repoRoot: root,
    dryRun: true,
    now: new Date('2026-06-12T03:04:05.000Z'),
  })

  assert.equal(plan.gitRemote, giteaUrl)
  assert.equal(plan.gitBranch, 'main')
})

test('creates a server update archive with manifest and only deployable paths', async () => {
  const root = await createFixture()
  const outputRoot = join(root, 'release', 'server')

  const result = await createServerPackage({
    repoRoot: root,
    outputRoot,
    gitInfo,
    skipBuild: true,
    now: new Date('2026-06-12T03:04:05.000Z'),
  })

  assert.equal(result.archiveName, 'tos-server-update-v0.9.8-beta.3.3-20260612110405-4e1c3e5.tar.gz')

  const { stdout } = await execFileAsync('tar', ['-tzf', result.archivePath])
  const entries = stdout.split(/\r?\n/).filter(Boolean)

  assert(entries.includes('deploy/manifest.json'))
  assert(entries.includes('deploy/apply-server-update.sh'))
  assert(entries.includes('app-version.json'))
  assert(entries.includes('tms-backend/app_version.py'))
  assert(entries.includes('tms-backend/data/release_updates_seed.json'))
  assert(entries.includes('tms-identity-service/pom.xml'))
  assert(entries.includes('tms-identity-service/src/main/java/Application.java'))
  assert(entries.includes('tms-identity-service/Dockerfile'))
  assert(entries.includes('tms-identity-service/.dockerignore'))
  assert(entries.includes('deploy/tos-identity/README.md'))
  assert(entries.includes('deploy/tos-identity/docker-compose.identity.example.yml'))
  assert(entries.includes('deploy/tos-identity/nginx-public-tos-no-authelia.inc.conf'))
  assert(entries.includes('deploy/tos-identity/public-deployment-urls.env.example'))
  assert(entries.includes('run-observer/app/main.py'))
  assert(entries.includes('run-observer/agent_runtime/runtime.py'))
  assert(entries.includes('run-observer/migrations/001_initial.sql'))
  assert(entries.includes('run-observer/Dockerfile'))
  assert(entries.includes('deploy/run-observer.compose.yml'))
  assert(entries.includes('deploy/run-observer.env.example'))
  assert(entries.includes('tms-frontend/dist/index.html'))
  assert(!entries.some((entry) => entry.includes('node_modules/')))
  assert(!entries.some((entry) => entry === 'tms-backend/Dockerfile'))
  assert(!entries.some((entry) => entry === 'tms-frontend/Dockerfile'))
  assert(!entries.some((entry) => entry.includes('nginx.conf')))
  assert(!entries.some((entry) => entry.includes('docker-compose.tos.yml')))
  assert(!entries.some((entry) => entry.includes('authelia/')))
  assert(!entries.some((entry) => entry.includes('deploy/tos-identity/private/')))
  assert(!entries.some((entry) => entry.endsWith('.env')))

  const deployScript = await readFile(join(result.stagingRoot, 'deploy', 'apply-server-update.sh'), 'utf8')
  assert.equal(deployScript.includes('\r'), false)

  const manifest = JSON.parse(
    await readFile(join(result.stagingRoot, 'deploy', 'manifest.json'), 'utf8'),
  )
  assert.equal(manifest.kind, 'tos-server-update')
  assert.equal(manifest.version, '0.9.8-beta.3.3')
  assert.equal(manifest.gitCommit, gitInfo.commit)
  assert.equal(manifest.gitDirty, false)
  assert.equal(manifest.backendUrl, '/tos/desktop-api')
  assert(manifest.includedPaths.includes('tms-frontend/dist'))
  assert(manifest.includedPaths.includes('tms-identity-service/src'))
  assert(manifest.includedPaths.includes('deploy/tos-identity/README.md'))
  assert(manifest.includedPaths.includes('run-observer/app'))
  assert(manifest.includedPaths.includes('run-observer/agent_runtime'))
  assert(manifest.includedPaths.includes('deploy/run-observer.compose.yml'))
  assert(manifest.includedPaths.includes('deploy/run-observer.env.example'))
  assert(!manifest.includedPaths.includes('deploy/tos-identity'))
  assert.deepEqual(manifest.releaseUpdateRecord, {
    recordKey: `git-${gitInfo.commit}`,
    version: '0.9.8-beta.3.3',
    releaseDate: '2026-06-12',
    category: 'improved',
    pageName: '服务器部署',
    pagePath: '/release-updates',
    title: 'Server deploy 0.9.8-beta.3.3',
    description: '由服务器部署自动记录：0.9.8-beta.3.3 (4e1c3e5)。',
    createdBy: 'git:deploy',
  })
  assert.equal(manifest.releaseAnnouncement, null)
  assert.equal(Object.hasOwn(manifest, 'archivePath'), false)
})

test('refuses to create a formal archive from a dirty worktree', async () => {
  const root = await createFixture()

  await assert.rejects(
    () => createServerPackage({
      repoRoot: root,
      gitInfo: { ...gitInfo, dirty: true },
      skipBuild: true,
      now: new Date('2026-06-12T03:04:05.000Z'),
    }),
    /clean worktree/,
  )
})

async function createFixture({
  appVersion = '0.9.8-beta.3.3',
  releaseVersion = appVersion,
} = {}) {
  const root = await mkdtemp(join(tmpdir(), 'tos-server-package-'))

  await writeJson(join(root, 'app-version.json'), { version: appVersion })
  await writeJson(join(root, 'tms-frontend', 'src', 'shared', 'version', 'releaseNotes.json'), {
    version: releaseVersion,
    date: '2026-06-12',
    added: ['新增服务器发布包。'],
    improved: [],
    fixed: [],
  })

  await writeText(join(root, 'scripts', 'server', 'apply-server-update.sh'), '#!/usr/bin/env bash\r\n')
  await writeText(join(root, 'tms-backend', 'app_version.py'), `APP_VERSION = "${appVersion}"\n`)
  await writeText(join(root, 'tms-backend', 'main.py'), 'print("main")\n')
  await writeText(join(root, 'tms-backend', 'backend_launcher.py'), 'print("launcher")\n')
  await writeText(join(root, 'tms-backend', 'requirements.txt'), 'fastapi\n')
  await writeText(join(root, 'tms-backend', 'api', 'module.py'), '# api\n')
  await writeText(join(root, 'tms-backend', 'modules', 'module.py'), '# module\n')
  await writeText(join(root, 'tms-backend', 'scripts', 'maintenance.py'), '# maintenance\n')
  await writeText(join(root, 'tms-backend', 'templates', 'template.txt'), 'template\n')
  await writeText(join(root, 'tms-backend', 'utils', 'file_utils.py'), '# utils\n')
  await writeJson(join(root, 'tms-backend', 'data', 'release_updates_seed.json'), [])

  await writeText(join(root, 'tms-identity-service', 'pom.xml'), '<project></project>\n')
  await writeText(join(root, 'tms-identity-service', 'src', 'main', 'java', 'Application.java'), 'class Application {}\n')
  await writeText(join(root, 'tms-identity-service', 'Dockerfile'), 'FROM eclipse-temurin:21-jre\n')
  await writeText(join(root, 'tms-identity-service', '.dockerignore'), '.env*\ntarget/\n')

  await writeText(join(root, 'deploy', 'tos-identity', 'README.md'), '# Identity deployment templates\n')
  await writeText(
    join(root, 'deploy', 'tos-identity', 'docker-compose.identity.example.yml'),
    'services:\n  tos-identity:\n    build: ./tms-identity-service\n',
  )
  await writeText(
    join(root, 'deploy', 'tos-identity', 'nginx-public-tos-no-authelia.inc.conf'),
    'auth_request off;\nauth_basic off;\n',
  )
  await writeText(
    join(root, 'deploy', 'tos-identity', 'nginx-cloudreve-independent-server.example.conf'),
    'server { listen 443 ssl; }\n',
  )
  await writeText(
    join(root, 'deploy', 'tos-identity', 'nginx-fastapi-auth.inc.conf'),
    'auth_request /_tos_identity_authz;\n',
  )
  await writeText(
    join(root, 'deploy', 'tos-identity', 'nginx-identity-rate-limit.http.conf'),
    'limit_req_zone $binary_remote_addr zone=identity:10m rate=10r/s;\n',
  )
  await writeText(
    join(root, 'deploy', 'tos-identity', 'nginx-identity.locations.conf'),
    'location /tos/identity-api/ {}\n',
  )
  await writeText(
    join(root, 'deploy', 'tos-identity', 'public-deployment-urls.env.example'),
    'TOS_PORTAL_PUBLIC_URL=https://tos.example.test/tos/\n',
  )
  await writeText(
    join(root, 'deploy', 'tos-identity', 'private', 'tos-identity.env'),
    'TOS_IDENTITY_DB_PASSWORD=sentinel-must-not-ship\n',
  )

  await writeText(join(root, 'run-observer', 'app', 'main.py'), 'app = object()\n')
  await writeText(join(root, 'run-observer', 'agent_runtime', 'runtime.py'), '# runtime\n')
  await writeText(join(root, 'run-observer', 'contracts', 'run-event-v1.schema.json'), '{}\n')
  await writeText(join(root, 'run-observer', 'migrations', '001_initial.sql'), 'SELECT 1;\n')
  await writeText(join(root, 'run-observer', 'requirements.txt'), 'fastapi\n')
  await writeText(join(root, 'run-observer', 'Dockerfile'), 'FROM python:3.12-slim\n')
  await writeText(join(root, 'run-observer', '.dockerignore'), '.env*\n')
  await writeText(join(root, 'run-observer', '.env.example'), 'RUN_OBSERVER_INGEST_TOKEN=\n')
  await writeText(join(root, 'run-observer', 'docker-compose.fragment.yml'), 'services: {}\n')
  await writeText(join(root, 'run-observer', 'README.md'), '# Run Observer\n')
  await writeText(join(root, 'deploy', 'run-observer.compose.yml'), 'services: {}\n')
  await writeText(
    join(root, 'deploy', 'run-observer.env.example'),
    'RUN_OBSERVER_URL=http://run-observer:8090\n',
  )

  await writeText(join(root, 'tms-frontend', 'index.html'), '<div id="app"></div>\n')
  await writeJson(join(root, 'tms-frontend', 'package.json'), { name: 'fixture' })
  await writeJson(join(root, 'tms-frontend', 'package-lock.json'), { name: 'fixture', lockfileVersion: 3 })
  await writeText(join(root, 'tms-frontend', 'tsconfig.json'), '{}\n')
  await writeText(join(root, 'tms-frontend', 'tsconfig.node.json'), '{}\n')
  await writeText(join(root, 'tms-frontend', 'vite.config.ts'), 'export default {}\n')
  await writeText(join(root, 'tms-frontend', 'src', 'main.ts'), 'console.info("source")\n')
  await writeText(join(root, 'tms-frontend', 'dist', 'index.html'), '<html></html>\n')

  await writeText(join(root, 'tms-backend', 'Dockerfile'), 'FROM python\n')
  await writeText(join(root, 'tms-frontend', 'nginx.conf'), 'server {}\n')
  await writeText(join(root, 'docker-compose.tos.yml'), 'services: {}\n')
  await writeText(join(root, 'authelia', 'config.yml'), 'theme: light\n')
  await writeText(join(root, 'node_modules', 'ignore-me', 'index.js'), 'module.exports = {}\n')

  return root
}

async function writeJson(filePath, value) {
  await writeText(filePath, `${JSON.stringify(value, null, 2)}\n`)
}

async function writeText(filePath, content) {
  await mkdir(join(filePath, '..'), { recursive: true })
  await writeFile(filePath, content)
}
