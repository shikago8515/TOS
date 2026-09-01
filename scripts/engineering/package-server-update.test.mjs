import assert from 'node:assert/strict'
import { execFile, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { test } from 'node:test'

import {
  buildArchiveName,
  createServerPackage,
  validateReleaseMetadata,
} from './package-server-update.mjs'

const execFileAsync = promisify(execFile)
const newBuildImageReference = 'registry.example.invalid/tos-backend:fixture-build'
const newBuildImageId = `sha256:${'a'.repeat(64)}`
const oldContainerImageId = `sha256:${'b'.repeat(64)}`
const backendContainerId = 'c'.repeat(64)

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
  const pythonCommand = resolveFixturePython()
  assert(pythonCommand, 'Python is required for the Agent persistence fixture')
  return spawnSync(pythonCommand, ['-c', source], {
    encoding: 'utf8',
    env: {
      ...process.env,
      AGENT_PERSISTENCE_DATA_DIR: agentPersistenceDataDir,
      COMPOSE_CONFIG_JSON: JSON.stringify(composeConfig),
    },
  })
}

async function assertPathDoesNotExist(path) {
  await assert.rejects(
    () => stat(path),
    (error) => {
      assert.equal(error?.code, 'ENOENT')
      return true
    },
  )
}

async function readOptionalText(path) {
  try {
    return await readFile(path, 'utf8')
  } catch (error) {
    if (error?.code === 'ENOENT') return ''
    throw error
  }
}

async function assertFastApiPreflightFailureIsSafe(fixture, sensitiveValues = []) {
  assert.notEqual(fixture.result.status, 0)
  assert.match(
    fixture.result.stderr,
    /FastAPI identity environment failed effective Compose validation/,
  )
  const capturedText = [
    fixture.result.stdout,
    fixture.result.stderr,
    await readOptionalText(fixture.commandLog),
    await readOptionalText(fixture.eventLog),
    await readOptionalText(fixture.pythonArgvLog),
  ].join('\n')
  for (const sensitiveValue of sensitiveValues.filter(Boolean)) {
    assert.doesNotMatch(capturedText, new RegExp(sensitiveValue.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
  }
  await assertPathDoesNotExist(join(fixture.deploymentRoot, 'backups'))
  await assertPathDoesNotExist(join(fixture.deploymentRoot, '.deploy_uploads', 'applied'))
  await assertPathDoesNotExist(fixture.buildMarker)
  await assertPathDoesNotExist(fixture.upMarker)
  assert.equal(
    await readFile(join(fixture.deploymentRoot, 'tms-backend', 'api', 'original.txt'), 'utf8'),
    'original backend\n',
  )
}

async function readEventLog(path) {
  return (await readFile(path, 'utf8')).trim().split(/\r?\n/)
}

function assertEventsInOrder(events, expectedEvents) {
  let previousIndex = -1
  for (const expectedEvent of expectedEvents) {
    const nextIndex = events.indexOf(expectedEvent, previousIndex + 1)
    assert.notEqual(
      nextIndex,
      -1,
      `Missing ordered event ${expectedEvent}; events were:\n${events.join('\n')}`,
    )
    previousIndex = nextIndex
  }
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

function resolveBehaviorBashCommand() {
  if (process.platform !== 'win32') {
    return 'bash'
  }

  for (const pathEntry of (process.env.PATH ?? '').split(';').filter(Boolean)) {
    if (!['bin', 'cmd'].includes(basename(pathEntry).toLowerCase())) {
      continue
    }
    const gitRoot = resolve(pathEntry, '..')
    const gitBash = join(gitRoot, 'bin', 'bash.exe')
    const gitCp = join(gitRoot, 'usr', 'bin', 'cp.exe')
    if (existsSync(gitBash) && existsSync(gitCp)) {
      return gitBash
    }
  }

  const gitExecPath = spawnSync('git', ['--exec-path'], { encoding: 'utf8' })
  if (gitExecPath.status !== 0) {
    return null
  }
  const gitBash = resolve(gitExecPath.stdout.trim(), '..', '..', '..', 'bin', 'bash.exe')
  return existsSync(gitBash) ? gitBash : null
}

function resolveBehaviorBashUtilityPath(bashCommand) {
  if (process.platform === 'win32') {
    const utilityPaths = [
      resolve(dirname(bashCommand), '..', 'usr', 'bin'),
      ...(process.env.PATH ?? '')
        .split(';')
        .filter(Boolean)
        .flatMap((pathEntry) => [
          pathEntry,
          resolve(pathEntry, '..', 'usr', 'bin'),
        ]),
    ]
    const utilityPath = utilityPaths.find((pathEntry) => existsSync(join(pathEntry, 'cp.exe')))
    return utilityPath ? toBashPath(bashCommand, utilityPath) : null
  }

  const probe = spawnSync(bashCommand, ['-lc', 'command -v cp'], {
    encoding: 'utf8',
  })
  const commandPath = probe.stdout.trim()
  return probe.status === 0 && commandPath.startsWith('/') ? dirname(commandPath) : null
}

function resolveFixturePython() {
  for (const command of process.platform === 'win32' ? ['python'] : ['python3', 'python']) {
    const probe = spawnSync(command, ['-c', 'import sys; print(sys.executable)'], {
      encoding: 'utf8',
    })
    if (probe.status === 0 && probe.stdout.trim()) {
      return probe.stdout.trim()
    }
  }
  return null
}

function toBashPath(_bashCommand, filePath) {
  if (process.platform !== 'win32') {
    return filePath
  }
  const normalized = filePath.replaceAll('\\', '/')
  const drivePath = normalized.match(/^([A-Za-z]):\/(.*)$/)
  assert(drivePath, `Cannot convert Windows path for Bash fixture: ${filePath}`)
  return `/${drivePath[1].toLowerCase()}/${drivePath[2]}`
}

function toBashArgumentPath(filePath) {
  return process.platform === 'win32' ? filePath.replaceAll('\\', '/') : filePath
}

function resolveLinuxBehaviorRuntime() {
  if (process.platform !== 'win32') {
    return { command: 'bash', prefixArguments: [], bashArguments: [] }
  }

  const probe = spawnSync(
    'wsl.exe',
    ['-e', 'sh', '-c', 'command -v bash >/dev/null && command -v python3 >/dev/null'],
    { stdio: 'ignore' },
  )
  return probe.status === 0
    ? { command: 'wsl.exe', prefixArguments: ['-e'], bashArguments: ['bash'] }
    : null
}

function toLinuxBehaviorPath(runtime, filePath) {
  if (process.platform !== 'win32') {
    return filePath
  }

  const converted = spawnSync(
    runtime.command,
    [...runtime.prefixArguments, 'wslpath', '-a', filePath],
    { encoding: 'utf8' },
  )
  assert.equal(converted.status, 0, converted.stderr)
  return converted.stdout.trim()
}

function toLinuxBehaviorPaths(runtime, filePaths) {
  if (process.platform !== 'win32') {
    return filePaths
  }

  const converted = spawnSync(
    runtime.command,
    [
      ...runtime.prefixArguments,
      'sh',
      '-c',
      'for path do wslpath -a "$path"; done',
      'fixture',
      ...filePaths,
    ],
    { encoding: 'utf8' },
  )
  assert.equal(converted.status, 0, converted.stderr)
  return converted.stdout.trim().split(/\r?\n/)
}

function buildLinuxBehaviorBashArguments(runtime, behaviorScript, scriptArguments = []) {
  return [
    ...runtime.prefixArguments,
    ...runtime.bashArguments,
    '-c',
    behaviorScript,
    'fixture',
    ...scriptArguments,
  ]
}

async function runGracefulNginxConfiguratorFixture(testContext, {
  apply = false,
  nginxExitCode = 0,
  siteContent = `server {
    location /tos/desktop-api/ {
        proxy_pass http://127.0.0.1:18000;
    }
    location /tos/ {
        proxy_pass http://127.0.0.1:18080;
    }
    location /identity/ {
        proxy_pass http://127.0.0.1:18089;
    }
    location /cloudreve/ {
        proxy_pass http://127.0.0.1:15212;
    }
}
`,
  siteSymlink = false,
} = {}) {
  const linuxRuntime = resolveLinuxBehaviorRuntime()
  if (!linuxRuntime) {
    testContext.skip('No Linux runtime is available for graceful Nginx behavior.')
    return null
  }

  const fixtureRoot = await mkdtemp(join(tmpdir(), 'tos-graceful-nginx-'))
  testContext.after(() => rm(fixtureRoot, { recursive: true, force: true }))
  const configRoot = join(fixtureRoot, 'nginx')
  const stubBin = join(fixtureRoot, 'bin')
  const realSiteFile = join(configRoot, siteSymlink ? 'tos-site-real.conf' : 'tos-site.conf')
  const siteFile = join(configRoot, 'tos-site.conf')
  const upstreamFile = join(configRoot, 'tos-active-upstreams.conf')
  const backupRoot = join(fixtureRoot, 'backups')
  const eventLog = join(fixtureRoot, 'events.log')
  const scriptPath = fileURLToPath(new URL('../server/configure-graceful-upstreams.sh', import.meta.url))

  await writeText(realSiteFile, siteContent)
  await writeText(join(stubBin, 'sudo'), `#!/bin/bash
printf 'sudo %s\\n' "$*" >> "$EVENT_LOG"
exec "$@"
`)
  await writeText(join(stubBin, 'nginx'), `#!/bin/bash
printf 'nginx-test\\n' >> "$EVENT_LOG"
exit "$NGINX_EXIT_CODE"
`)
  await writeText(join(stubBin, 'systemctl'), `#!/bin/bash
printf 'systemctl %s\\n' "$*" >> "$EVENT_LOG"
exit 0
`)
  await Promise.all([
    chmod(join(stubBin, 'sudo'), 0o755),
    chmod(join(stubBin, 'nginx'), 0o755),
    chmod(join(stubBin, 'systemctl'), 0o755),
  ])

  const linuxPaths = toLinuxBehaviorPaths(linuxRuntime, [
    scriptPath,
    fixtureRoot,
    stubBin,
    siteFile,
    realSiteFile,
    upstreamFile,
    backupRoot,
    eventLog,
  ])
  const behaviorScript = String.raw`
set -u
script_path="$1"
fixture_root="$2"
stub_bin="$3"
site_file="$4"
real_site_file="$5"
upstream_file="$6"
backup_root="$7"
event_log="$8"
site_symlink="$9"
shift 9
apply_mode="$1"
nginx_exit_code="$2"
if [ "$site_symlink" = "1" ]; then
  ln -s -- "$real_site_file" "$site_file"
fi
set +e
PATH="$stub_bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin" \
EVENT_LOG="$event_log" \
NGINX_EXIT_CODE="$nginx_exit_code" \
TOS_GRACEFUL_NGINX_BACKUP_ROOT="$backup_root" \
bash "$script_path" $apply_mode --site-file "$site_file" --upstream-file "$upstream_file"
status=$?
set -e
exit "$status"
`
  const result = spawnSync(
    linuxRuntime.command,
    buildLinuxBehaviorBashArguments(linuxRuntime, behaviorScript, [
      ...linuxPaths,
      siteSymlink ? '1' : '0',
      apply ? '--apply' : '',
      String(nginxExitCode),
    ]),
    { encoding: 'utf8' },
  )

  return {
    backupRoot,
    eventLog,
    fixtureRoot,
    originalSite: siteContent,
    realSiteFile,
    result,
    siteFile,
    upstreamFile,
  }
}

async function runGracefulDeployLibFixture(testContext, snippet, {
  activeBackendPort = 18000,
  activeFrontendPort = 18080,
  activeIdentityPort = 18089,
  backendVersion = '1.2.3',
  candidateImageId = newBuildImageId,
  drainTimeout = '60',
  establishedCounts = [0],
  lockExitCode = 0,
  nginxExitCode = 0,
} = {}) {
  const linuxRuntime = resolveLinuxBehaviorRuntime()
  if (!linuxRuntime) {
    testContext.skip('No Linux runtime is available for graceful deploy behavior.')
    return null
  }

  const fixtureRoot = await mkdtemp(join(tmpdir(), 'tos-graceful-deploy-'))
  testContext.after(() => rm(fixtureRoot, { recursive: true, force: true }))
  const stubBin = join(fixtureRoot, 'bin')
  const activeUpstreamFile = join(fixtureRoot, 'tos-active-upstreams.conf')
  const stateFile = join(fixtureRoot, '.deploy_uploads', 'graceful-state.json')
  const lockFile = join(fixtureRoot, '.deploy.lock')
  const eventLog = join(fixtureRoot, 'events.log')
  const establishedCountsFile = join(fixtureRoot, 'established-counts.txt')
  const stateModeFile = join(fixtureRoot, 'state-mode.txt')
  const libraryPath = fileURLToPath(new URL('../server/graceful-deploy-lib.sh', import.meta.url))
  const candidateContainerId = 'd'.repeat(64)

  await writeText(activeUpstreamFile, `upstream tos_backend_active {
    server 127.0.0.1:${activeBackendPort};
}

upstream tos_frontend_active {
    server 127.0.0.1:${activeFrontendPort};
}

upstream tos-identity-active {
    server 127.0.0.1:${activeIdentityPort};
}
`)
  await writeText(establishedCountsFile, `${establishedCounts.join('\n')}\n`)
  await writeText(join(stubBin, 'flock'), `#!/bin/bash
printf 'lock-attempt\\n' >> "$EVENT_LOG"
exit "$LOCK_EXIT_CODE"
`)
  await writeText(join(stubBin, 'stat'), `#!/bin/bash
if [ "$1" = "-c" ] && [ "$2" = "%u:%g:%a" ] && [ "$3" = "$ACTIVE_UPSTREAM_FILE" ]; then
  printf '0:0:644\\n'
  exit 0
fi
exec /usr/bin/stat "$@"
`)
  await writeText(join(stubBin, 'sudo'), '#!/bin/bash\nexec "$@"\n')
  await writeText(join(stubBin, 'nginx'), `#!/bin/bash
printf 'nginx-test\\n' >> "$EVENT_LOG"
exit "$NGINX_EXIT_CODE"
`)
  await writeText(join(stubBin, 'systemctl'), `#!/bin/bash
printf 'systemctl %s\\n' "$*" >> "$EVENT_LOG"
exit 0
`)
  await writeText(join(stubBin, 'ss'), `#!/bin/bash
count="$(head -n 1 "$ESTABLISHED_COUNTS_FILE")"
tail -n +2 "$ESTABLISHED_COUNTS_FILE" > "$ESTABLISHED_COUNTS_FILE.next"
mv -f "$ESTABLISHED_COUNTS_FILE.next" "$ESTABLISHED_COUNTS_FILE"
if [ -z "$count" ]; then count=0; fi
port="$(printf '%s' "$*" | sed -n 's/.*sport = :\\([0-9][0-9]*\\).*/\\1/p')"
printf 'ss:%s:%s\\n' "$port" "$count" >> "$EVENT_LOG"
if [ "$count" -gt 0 ]; then
  printf '127.0.0.1:%s 127.0.0.1:50000\\n' "$port"
fi
`)
  await writeText(join(stubBin, 'sleep'), `#!/bin/bash
printf 'sleep:%s\\n' "$1" >> "$EVENT_LOG"
`)
  await writeText(join(stubBin, 'docker'), `#!/bin/bash
printf 'docker %s\\n' "$*" >> "$EVENT_LOG"
case "$*" in
  "image inspect --format {{.Id}} tos-tos-backend"|"image inspect --format {{.Id}} tos-tos-frontend"|"image inspect --format {{.Id}} tos-identity-prebuilt:latest") printf '%s\\n' "$EXPECTED_IMAGE_ID" ;;
  "inspect --format {{.Image}} ${candidateContainerId}") printf '%s\\n' "$CANDIDATE_IMAGE_ID" ;;
  "rm -f ${candidateContainerId}") exit 0 ;;
  *) exit 64 ;;
esac
`)
  await writeText(join(stubBin, 'curl'), `#!/bin/bash
output_file=""
write_status=0
url=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    --output) shift; output_file="$1" ;;
    --write-out) shift; write_status=1 ;;
    http://*) url="$1" ;;
  esac
  shift
done
if [ -n "$output_file" ]; then
  case "$url" in
    *:18001/*) printf '{"version":"%s"}\\n' "$BACKEND_VERSION" > "$output_file" ;;
    *:18090/*) printf '{"status":"UP"}\\n' > "$output_file" ;;
    *) printf '<!doctype html><html><body><div id="app"></div></body></html>\\n' > "$output_file" ;;
  esac
fi
if [ "$write_status" = "1" ]; then printf '200'; fi
exit 0
`)
  await Promise.all(
    ['flock', 'stat', 'sudo', 'nginx', 'systemctl', 'ss', 'sleep', 'docker', 'curl']
      .map((file) => chmod(join(stubBin, file), 0o755)),
  )

  const linuxPaths = toLinuxBehaviorPaths(linuxRuntime, [
    libraryPath,
    fixtureRoot,
    stubBin,
    activeUpstreamFile,
    stateFile,
    lockFile,
    eventLog,
    establishedCountsFile,
    stateModeFile,
  ])
  const behaviorScript = String.raw`
set -u
library_path="$1"
fixture_root="$2"
stub_bin="$3"
active_upstream_file="$4"
state_file="$5"
lock_file="$6"
event_log="$7"
established_counts_file="$8"
state_mode_file="$9"
shift 9
snippet="$1"
runtime_root="/tmp/tos-graceful-deploy-$(basename "$fixture_root")"
runtime_active_upstream_file="$runtime_root/tos-active-upstreams.conf"
runtime_state_file="$runtime_root/.deploy_uploads/graceful-state.json"
runtime_lock_file="$runtime_root/.deploy.lock"
rm -rf -- "$runtime_root"
mkdir -p -m 0700 "$runtime_root/.deploy_uploads"
cp -- "$active_upstream_file" "$runtime_active_upstream_file"
chmod 0644 "$runtime_active_upstream_file"

docker_compose() {
  printf 'compose %s\n' "$*" >> "$EVENT_LOG"
  case "$*" in
    "config --format json") printf '%s\n' '{"name":"tos","services":{"tos-backend":{},"tos-frontend":{},"tos-identity":{"image":"tos-identity-prebuilt:latest"}}}' ;;
    run\ -d\ --no-deps\ --name\ *\ -p\ 127.0.0.1:*) printf '%s\n' "$CANDIDATE_CONTAINER_ID" ;;
    *) return 64 ;;
  esac
}
export -f docker_compose

set +e
PATH="$stub_bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin" \
ACTIVE_UPSTREAM_FILE="$runtime_active_upstream_file" \
EVENT_LOG="$event_log" \
ESTABLISHED_COUNTS_FILE="$established_counts_file" \
LOCK_EXIT_CODE="$2" \
NGINX_EXIT_CODE="$3" \
CANDIDATE_IMAGE_ID="$4" \
EXPECTED_IMAGE_ID="$5" \
CANDIDATE_CONTAINER_ID="$6" \
BACKEND_VERSION="$7" \
TOS_ROOT="$runtime_root" \
TOS_GRACEFUL_ACTIVE_UPSTREAM_FILE="$runtime_active_upstream_file" \
TOS_GRACEFUL_STATE_FILE="$runtime_state_file" \
TOS_GRACEFUL_LOCK_FILE="$runtime_lock_file" \
TOS_GRACEFUL_DRAIN_TIMEOUT_SECONDS="$8" \
TOS_GRACEFUL_DEPLOY_ENABLED=1 \
TOS_GRACEFUL_DEPLOY_ID="fixture-deploy" \
TOS_VERIFY_RETRIES=2 \
TOS_VERIFY_DELAY=0 \
bash -c 'source "$1"; eval "$2"' fixture "$library_path" "$snippet"
status=$?
set -e
cp -- "$runtime_active_upstream_file" "$active_upstream_file"
if [ -f "$runtime_state_file" ]; then
  /usr/bin/stat -c '%a' "$runtime_state_file" > "$state_mode_file"
  mkdir -p -- "$(dirname "$state_file")"
  cp -- "$runtime_state_file" "$state_file"
fi
rm -rf -- "$runtime_root"
exit "$status"
`
  const result = spawnSync(
    linuxRuntime.command,
    buildLinuxBehaviorBashArguments(linuxRuntime, behaviorScript, [
      ...linuxPaths,
      snippet,
      String(lockExitCode),
      String(nginxExitCode),
      candidateImageId,
      newBuildImageId,
      candidateContainerId,
      backendVersion,
      drainTimeout,
    ]),
    { encoding: 'utf8' },
  )

  return {
    activeUpstreamFile,
    eventLog,
    result,
    stateFile,
    stateModeFile,
  }
}

test('native Linux behavior runtime executes Bash without treating the executable as a script file', {
  skip: resolveBehaviorBashCommand() ? false : 'No native Bash fixture runtime is available.',
}, () => {
  const bashCommand = resolveBehaviorBashCommand()
  assert(bashCommand)
  const result = spawnSync(
    bashCommand,
    buildLinuxBehaviorBashArguments(
      { command: bashCommand, prefixArguments: [], bashArguments: [] },
      'printf native-linux-runtime-ok',
    ),
    { encoding: 'utf8' },
  )

  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.stdout, 'native-linux-runtime-ok')
})

function createComposeDocument({
  hostDataDir,
  hostUploadsDir,
  containerDataDir,
  variant = 'valid',
  image = newBuildImageReference,
  fastApiIdentity = false,
  fastApiIdentityMode = 'server',
  fastApiProxySecret = 'fixture-fastapi-proxy-secret-value-0001',
}) {
  const volumes = [
    { type: 'bind', source: hostDataDir, target: containerDataDir },
  ]
  if (hostUploadsDir) {
    volumes.push(
      { type: 'bind', source: hostUploadsDir, target: '/app/data/uploads' },
      { type: 'bind', source: hostUploadsDir, target: '/app/uploads' },
    )
  }

  if (variant === 'missing-data-uploads') {
    volumes.splice(volumes.findIndex((mount) => mount.target === '/app/data/uploads'), 1)
  } else if (variant === 'missing-app-uploads') {
    volumes.splice(volumes.findIndex((mount) => mount.target === '/app/uploads'), 1)
  } else if (variant === 'duplicate-app-uploads') {
    volumes.push({ type: 'bind', source: hostUploadsDir, target: '/app/uploads' })
  } else if (variant === 'non-bind-app-uploads') {
    const mount = volumes.find((candidate) => candidate.target === '/app/uploads')
    mount.type = 'volume'
  } else if (variant === 'wrong-realpath-app-uploads') {
    const mount = volumes.find((candidate) => candidate.target === '/app/uploads')
    mount.source = `${hostUploadsDir}-private-sensitive`
  }

  const backendEnvironment = {
    TMS_BACKEND_DATA_DIR: containerDataDir,
    TOS_EXCEL_UPLOAD_BACKUP_ENABLED: 'true',
  }
  if (fastApiIdentity) {
    backendEnvironment.TOS_FASTAPI_IDENTITY_MODE = fastApiIdentityMode
    if (fastApiProxySecret !== null) {
      backendEnvironment.TOS_FASTAPI_PROXY_SECRET = fastApiProxySecret
    }
  }

  return {
    services: {
      'tos-backend': {
        image,
        environment: backendEnvironment,
        volumes,
      },
      'tos-frontend': { image },
      'tos-identity': { image: 'tos-identity-prebuilt:latest' },
    },
  }
}

function createInspectDocument({
  hostDataDir,
  hostUploadsDir,
  containerDataDir,
  imageId,
  variant = 'valid',
}) {
  const compose = createComposeDocument({
    hostDataDir,
    hostUploadsDir,
    containerDataDir,
    variant,
  })
  const backend = compose.services['tos-backend']
  return [{
    Image: imageId,
    Config: {
      Env: [
        `TMS_BACKEND_DATA_DIR=${containerDataDir}`,
        'TOS_EXCEL_UPLOAD_BACKUP_ENABLED=true',
      ],
    },
    Mounts: backend.volumes.map((mount) => ({
      Type: mount.type,
      Source: mount.source,
      Destination: mount.target,
    })),
  }]
}

function successfulDeploymentCurlStub() {
  return `#!/bin/bash
output_file=""
headers_file=""
write_status=0
url=""
method="GET"
while [ "$#" -gt 0 ]; do
  case "$1" in
    --output)
      shift
      output_file="$1"
      ;;
    --dump-header)
      shift
      headers_file="$1"
      ;;
    --write-out)
      shift
      write_status=1
      ;;
    --request)
      shift
      method="$1"
      ;;
    http://*|https://*)
      url="$1"
      ;;
  esac
  shift
done
if [ -n "\${CURL_URL_LOG:-}" ]; then printf '%s\\n' "$url" >> "$CURL_URL_LOG"; fi
if [ -n "$EVENT_LOG" ]; then printf '%s\\n' health >> "$EVENT_LOG"; fi
if [ -n "$HEALTH_MARKER" ]; then touch "$HEALTH_MARKER"; fi
if [ "$GRACEFUL_ENABLED" = "1" ] || [ "$CANDIDATE_VALIDATION_ENABLED" = "1" ]; then
  case "$url" in
    http://127.0.0.1:18001/*)
      printf '%s\\n' candidate-backend:ready >> "$EVENT_LOG"
      if [ "$GRACEFUL_FAIL_STAGE" = "candidate-ready" ]; then exit 22; fi
      ;;
    http://127.0.0.1:18081/*)
      printf '%s\\n' candidate-frontend:ready >> "$EVENT_LOG"
      ;;
    http://127.0.0.1:18090/*)
      printf '%s\\n' candidate-identity:ready >> "$EVENT_LOG"
      if [ "$GRACEFUL_FAIL_STAGE" = "candidate-identity-ready" ]; then exit 22; fi
      ;;
    http://127.0.0.1:18000/*)
      printf '%s\\n' formal-backend:ready >> "$EVENT_LOG"
      if [ "$GRACEFUL_FAIL_STAGE" = "formal-ready" ]; then exit 22; fi
      ;;
    http://127.0.0.1:18080/*)
      printf '%s\\n' formal-frontend:ready >> "$EVENT_LOG"
      ;;
    http://127.0.0.1:18088/*|http://127.0.0.1:18089/*)
      printf '%s\\n' formal-identity:ready >> "$EVENT_LOG"
      if [ "$GRACEFUL_FAIL_STAGE" = "formal-identity-ready" ]; then exit 22; fi
      ;;
    *api/system/config/installer-versions*)
      printf '%s\\n' public-probe >> "$EVENT_LOG"
      ;;
    *api/v1/auth/capabilities*)
      printf '%s\\n' public-identity-probe >> "$EVENT_LOG"
      ;;
  esac
fi
if [ -n "$headers_file" ]; then
  if [ "$method" = "POST" ] && [[ "$url" = *api/v1/auth/login ]]; then
    printf 'HTTP/1.1 403 Forbidden\\r\\nContent-Type: application/problem+json\\r\\n\\r\\n' > "$headers_file"
  else
    printf 'HTTP/1.1 200 OK\\r\\nContent-Type: application/json\\r\\n\\r\\n' > "$headers_file"
  fi
fi
if [ -n "$output_file" ]; then
  case "$url" in
    http://127.0.0.1:18000/*|http://127.0.0.1:18001/*) printf '%s\\n' '{"version":"1.2.3"}' > "$output_file" ;;
    http://127.0.0.1:18080/*|http://127.0.0.1:18081/*) printf '%s\\n' '<!doctype html><html><body><div id="app"></div></body></html>' > "$output_file" ;;
    http://127.0.0.1:18088/*|http://127.0.0.1:18089/*|http://127.0.0.1:18090/*) printf '%s\\n' '{"status":"UP"}' > "$output_file" ;;
    *api/system/config/installer-versions*) printf '%s\\n' '{"latest":null}' > "$output_file" ;;
    *actuator/health/readiness*) printf '%s\\n' '{"status":"UP"}' > "$output_file" ;;
    *api/v1/auth/capabilities*) printf '%s\\n' '{"registrationEnabled":true,"passwordResetEnabled":true}' > "$output_file" ;;
    *api/v1/auth/login*) printf '%s\\n' '{"errorCode":"CSRF_TOKEN_INVALID"}' > "$output_file" ;;
    *api/v4/site/ping*) printf '%s\\n' '{"code":0,"data":"ok"}' > "$output_file" ;;
    *) printf '%s\\n' '<!doctype html><html><head><title>TOS</title></head><body><div id="app"></div></body></html>' > "$output_file" ;;
  esac
fi
if [ "$write_status" = "1" ]; then
  if [ "$method" = "POST" ] && [[ "$url" = *api/v1/auth/login ]]; then printf '403'; else printf '200'; fi
fi
exit 0
`
}

async function createApplyPackageSkeleton(packageRoot) {
  const applyScript = await readFile(
    new URL('../server/apply-server-update.sh', import.meta.url),
    'utf8',
  )
  const validator = await readFile(
    new URL('../server/validate-backend-persistence.py', import.meta.url),
    'utf8',
  )
  const gracefulDeployLibrary = await readFile(
    new URL('../server/graceful-deploy-lib.sh', import.meta.url),
    'utf8',
  )
  await writeText(join(packageRoot, 'deploy', 'apply-server-update.sh'), applyScript)
  await chmod(join(packageRoot, 'deploy', 'apply-server-update.sh'), 0o755)
  await writeText(join(packageRoot, 'deploy', 'validate-backend-persistence.py'), validator)
  await writeText(join(packageRoot, 'deploy', 'graceful-deploy-lib.sh'), gracefulDeployLibrary)
  await chmod(join(packageRoot, 'deploy', 'graceful-deploy-lib.sh'), 0o755)
  for (const directory of ['api', 'data', 'modules', 'scripts', 'templates', 'utils']) {
    await writeText(join(packageRoot, 'tms-backend', directory, '.fixture'), 'fixture\n')
  }
  for (const file of ['app_version.py', 'main.py', 'backend_launcher.py', 'requirements.txt']) {
    await writeText(join(packageRoot, 'tms-backend', file), 'fixture\n')
  }
  for (const directory of ['src', 'dist']) {
    await writeText(join(packageRoot, 'tms-frontend', directory, '.fixture'), 'fixture\n')
  }
  await writeText(
    join(packageRoot, 'tms-frontend', 'dist', 'index.html'),
    '<!doctype html><html><body><div id="app"></div></body></html>\n',
  )
  for (const file of [
    'index.html',
    'package.json',
    'package-lock.json',
    'tsconfig.json',
    'tsconfig.node.json',
    'vite.config.ts',
  ]) {
    await writeText(join(packageRoot, 'tms-frontend', file), 'fixture\n')
  }
  for (const file of ['pom.xml', 'Dockerfile', 'Dockerfile.prebuilt', '.dockerignore']) {
    await writeText(join(packageRoot, 'tms-identity-service', file), 'fixture\n')
  }
  await writeText(join(packageRoot, 'tms-identity-service', 'src', '.fixture'), 'fixture\n')
  await writeText(
    join(packageRoot, 'tms-identity-service', 'target', 'tms-identity-service-0.1.0-SNAPSHOT.jar'),
    'fixture\n',
  )
  await writeText(join(packageRoot, 'run-observer', 'app', '.fixture'), 'fixture\n')
  await writeText(join(packageRoot, 'run-observer', 'agent_runtime', '.fixture'), 'fixture\n')
  await writeText(join(packageRoot, 'deploy', 'run-observer.compose.yml'), 'services: {}\n')
  await writeText(join(packageRoot, 'deploy', 'run-observer.env.example'), 'fixture\n')
  await writeText(
    join(packageRoot, 'deploy', 'tos-identity', 'docker-compose.fastapi-identity.yml'),
    'services:\n  tos-backend:\n    env_file:\n      - ./private/tos-fastapi-identity.env\n',
  )
  await writeText(
    join(packageRoot, 'deploy', 'tos-identity', 'docker-compose.identity-prebuilt.yml'),
    'services: {}\n',
  )
  await writeText(
    join(packageRoot, 'deploy', 'tos-identity', 'docker-compose.identity-minio-shared.yml'),
    'services: {}\n',
  )
  const frontendDistFiles = [
    { path: '.fixture', sha256: sha256('fixture\n') },
    {
      path: 'index.html',
      sha256: sha256('<!doctype html><html><body><div id="app"></div></body></html>\n'),
    },
  ]
  await writeJson(join(packageRoot, 'deploy', 'manifest.json'), {
    version: '1.2.3',
    frontendDist: {
      algorithm: 'sha256',
      fileCount: frontendDistFiles.length,
      treeSha256: sha256(frontendDistFiles
        .map((entry) => `${entry.path}\0${entry.sha256}\n`)
        .join('')),
      files: frontendDistFiles,
    },
  })
  await writeJson(join(packageRoot, 'app-version.json'), { version: '1.2.3' })
}

async function createDeploymentSkeleton(deploymentRoot) {
  await writeText(join(deploymentRoot, 'tms-backend', 'api', 'original.txt'), 'original backend\n')
  await writeText(join(deploymentRoot, 'tms-frontend', 'src', 'original.txt'), 'original frontend\n')
  await writeText(join(deploymentRoot, 'app-version.json'), '{"version":"old"}\n')
  await writeText(join(deploymentRoot, 'docker-compose.tos.yml'), 'services: {}\n')
  await writeText(join(deploymentRoot, 'docker-compose.identity-staging.yml'), 'services: {}\n')
}

async function runServerApplyFixture(testContext, {
  sharedUploads = true,
  composeVariant = 'valid',
  inspectVariant = 'valid',
  inspectImageId = newBuildImageId,
  buildImageReferenceOutput = `${newBuildImageReference}\n`,
  buildImageIdOutput = `${newBuildImageId}\n`,
  validatePersistence = '1',
  validateSharedUploads = sharedUploads ? '1' : '0',
  createHostDataDirectories = true,
  cleanupFailureStep = '',
  stoppedStateOutput = 'false\n',
  composePreflightDelay = '0',
  tamperFrontendDist = false,
  graceful = false,
  gracefulFailStage = '',
  validateCandidatesBeforeSwitch = false,
  createActiveUpstreamFile = true,
  candidateBackendPort = '18001',
  candidateCleanupFailureService = '',
  existingCandidateName = '',
  preserveRunObserver = false,
  changeRunObserverAfterUp = false,
  formalImageDriftService = '',
  enableFastApiIdentity = false,
  forbidDirectFastApiEnvRead = false,
  fastApiComposeFailure = false,
  fastApiComposeMalformed = false,
  fastApiComposeError = 'fixture-compose-private-error-sentinel',
  fastApiEnvMetadata = '0:0:600',
  fastApiIdentityMode = 'server',
  fastApiProxySecret = 'fixture-fastapi-proxy-secret-value-0001',
} = {}) {
  const bashCommand = resolveBehaviorBashCommand()
  const pythonCommand = resolveFixturePython()
  assert(bashCommand, 'A native Bash runtime is required for the deployment behavior fixture')
  assert(pythonCommand, 'Python is required for the deployment behavior fixture')
  const bashUtilityPath = resolveBehaviorBashUtilityPath(bashCommand)
  assert(bashUtilityPath, 'The Bash fixture requires core utilities such as cp')

  const fixtureRoot = await mkdtemp(join(process.cwd(), '.tmp-tos-apply-behavior-'))
  testContext.after(() => rm(fixtureRoot, { recursive: true, force: true }))
  const deploymentRoot = join(fixtureRoot, 'deployment')
  const packageRoot = join(fixtureRoot, 'package')
  const stubBin = join(fixtureRoot, 'bin')
  const hostDataDir = join(deploymentRoot, sharedUploads ? 'data/backend' : 'backend-data')
  const hostUploadsDir = sharedUploads ? join(deploymentRoot, 'data/uploads') : null
  const containerDataDir = sharedUploads ? '/app/data' : '/app/backend-data'
  const commandLog = join(fixtureRoot, 'sudo.log')
  const eventLog = join(fixtureRoot, 'events.log')
  const pythonArgvLog = join(fixtureRoot, 'python-argv.log')
  const buildMarker = join(fixtureRoot, 'build-ran')
  const upMarker = join(fixtureRoot, 'up-ran')
  const healthMarker = join(fixtureRoot, 'health-ran')
  const composeJson = join(fixtureRoot, 'compose.json')
  const inspectJson = join(fixtureRoot, 'inspect.json')
  const buildImageReferenceFile = join(fixtureRoot, 'build-image-reference.txt')
  const buildImageIdFile = join(fixtureRoot, 'build-image-id.txt')
  const stoppedStateFile = join(fixtureRoot, 'stopped-state.txt')
  const packageArtifact = join(deploymentRoot, '.deploy_uploads', 'fixture-package.tar.gz')
  const backupRoot = join(deploymentRoot, 'backups')
  const activeUpstreamFile = join(fixtureRoot, 'tos-active-upstreams.conf')
  const candidateBackendContainerId = 'd'.repeat(64)
  const candidateFrontendContainerId = 'e'.repeat(64)
  const candidateIdentityContainerId = 'f'.repeat(64)
  const formalFrontendContainerId = 'a'.repeat(64)
  const formalIdentityContainerId = 'b'.repeat(64)
  const runObserverContainerId = '9'.repeat(64)
  const changedRunObserverContainerId = '7'.repeat(64)
  const runObserverImageId = `sha256:${'8'.repeat(64)}`

  await createApplyPackageSkeleton(packageRoot)
  if (tamperFrontendDist) {
    await writeText(
      join(packageRoot, 'tms-frontend', 'dist', 'index.html'),
      '<!doctype html><html><body>tampered</body></html>\n',
    )
  }
  await createDeploymentSkeleton(deploymentRoot)
  if (createHostDataDirectories) {
    await mkdir(hostDataDir, { recursive: true })
    if (hostUploadsDir) {
      await mkdir(hostUploadsDir, { recursive: true })
    }
  }
  await writeText(buildImageReferenceFile, buildImageReferenceOutput)
  await writeText(buildImageIdFile, buildImageIdOutput)
  await writeText(stoppedStateFile, stoppedStateOutput)
  await writeText(packageArtifact, 'fixture package\n')
  const runObserverEnvFile = join(deploymentRoot, 'deploy', 'private', 'run-observer.env')
  const fastApiEnvFile = join(deploymentRoot, 'private', 'tos-fastapi-identity.env')
  if (preserveRunObserver) {
    await writeText(
      runObserverEnvFile,
      `RUN_OBSERVER_SOURCE_AGENT_TOKEN=${'r'.repeat(48)}\n`,
    )
  }
  if (enableFastApiIdentity) {
    const proxySecretEntry = fastApiProxySecret === null
      ? ''
      : `TOS_FASTAPI_PROXY_SECRET=${fastApiProxySecret}\n`
    await writeText(
      fastApiEnvFile,
      `TOS_FASTAPI_IDENTITY_MODE=${fastApiIdentityMode}\n${proxySecretEntry}`,
    )
    await chmod(fastApiEnvFile, 0o600)
  }
  if (createActiveUpstreamFile) {
    await writeText(activeUpstreamFile, `upstream tos_backend_active {
    server 127.0.0.1:18000;
}

upstream tos_frontend_active {
    server 127.0.0.1:18080;
}

upstream tos-identity-active {
    server 127.0.0.1:18089;
}
`)
  }

  const jsonHostDataDir = hostDataDir
  const jsonHostUploadsDir = hostUploadsDir
    ? hostUploadsDir
    : null
  const composeDocument = createComposeDocument({
    hostDataDir: jsonHostDataDir,
    hostUploadsDir: jsonHostUploadsDir,
    containerDataDir,
    variant: composeVariant,
    image: buildImageReferenceOutput.endsWith('\n')
      ? buildImageReferenceOutput.slice(0, -1)
      : buildImageReferenceOutput,
    fastApiIdentity: enableFastApiIdentity,
    fastApiIdentityMode,
    fastApiProxySecret,
  })
  if (fastApiComposeMalformed) {
    await writeText(composeJson, '{malformed compose json\n')
  } else {
    await writeJson(composeJson, composeDocument)
  }
  await writeJson(inspectJson, createInspectDocument({
    hostDataDir: jsonHostDataDir,
    hostUploadsDir: jsonHostUploadsDir,
    containerDataDir,
    imageId: inspectImageId,
    variant: inspectVariant,
  }))

  await writeText(join(stubBin, 'sudo'), `#!/bin/bash
printf '%s\\n' "$*" >> "$COMMAND_LOG"
case "$*" in
  "docker compose -f docker-compose.tos.yml config --services")
    printf '%s\\n' tos-backend tos-frontend tos-identity
    ;;
  *" compose "*" config --services")
    printf '%s\\n' tos-backend tos-frontend tos-identity
    if [ "$TOS_RUN_OBSERVER_ENABLED" = "1" ]; then printf '%s\\n' run-observer; fi
    ;;
  "docker compose -f docker-compose.tos.yml config --format json")
    if [ "$COMPOSE_PREFLIGHT_DELAY" != 0 ]; then
      sleep "$COMPOSE_PREFLIGHT_DELAY"
    fi
    if [ -f "$BUILD_MARKER" ]; then
      printf '%s\\n' config-image >> "$EVENT_LOG"
    else
      printf '%s\\n' compose-preflight >> "$EVENT_LOG"
    fi
    cat "$COMPOSE_JSON"
    ;;
  *" compose "*" config --format json")
    if [[ "$*" = *"docker-compose.fastapi-identity.yml"* ]] && [ ! -f "$BUILD_MARKER" ]; then
      printf '%s\\n' fastapi-env-compose-read >> "$EVENT_LOG"
      if [ "$FASTAPI_COMPOSE_FAILURE" = "1" ]; then
        printf '%s\\n' "$FASTAPI_COMPOSE_ERROR" >&2
        exit 87
      fi
    fi
    if [ -f "$BUILD_MARKER" ]; then
      printf '%s\\n' config-image >> "$EVENT_LOG"
    else
      printf '%s\\n' compose-preflight >> "$EVENT_LOG"
    fi
    cat "$COMPOSE_JSON"
    ;;
  *" compose "*" build "*)
    if [[ "$*" = *"tos-identity"* ]] && [[ "$*" != *"tos-backend"* ]]; then
      printf '%s\\n' identity-build >> "$EVENT_LOG"
    else
      printf '%s\\n' build >> "$EVENT_LOG"
    fi
    touch "$BUILD_MARKER"
    ;;
  "docker image inspect --format {{.Id}} $NEW_BUILD_IMAGE_REFERENCE")
    printf '%s\\n' image-inspect >> "$EVENT_LOG"
    cat "$BUILD_IMAGE_ID_FILE"
    ;;
  "docker image inspect --format {{.Id}} tos-identity-prebuilt:latest")
    printf '%s\\n' identity-image-inspect >> "$EVENT_LOG"
    cat "$BUILD_IMAGE_ID_FILE"
    ;;
  "docker image inspect --format {{.Id}} "*)
    printf '%s\\n' unexpected-image-inspect >> "$EVENT_LOG"
    exit 64
    ;;
  *" compose "*" run -d --no-deps --name tos-backend-candidate-fixture-deploy -p 127.0.0.1:18001:8000 --entrypoint python -e TOS_AGENT_ENABLED=false -e RUN_OBSERVER_URL= tos-backend -m uvicorn main:app --host 0.0.0.0 --port 8000 --lifespan off"|\
  *" compose "*" run -d --no-deps --name tos-backend-candidate-fixture-deploy -p 127.0.0.1:18001:8000 tos-backend")
    printf '%s\\n' candidate-backend:start >> "$EVENT_LOG"
    printf '%s\\n' "$CANDIDATE_BACKEND_CONTAINER_ID"
    ;;
  *" compose "*" run -d --no-deps --name tos-frontend-candidate-fixture-deploy -p 127.0.0.1:18081:80 tos-frontend")
    printf '%s\\n' candidate-frontend:start >> "$EVENT_LOG"
    printf '%s\\n' "$CANDIDATE_FRONTEND_CONTAINER_ID"
    ;;
  *" compose "*" run -d --no-deps --name tos-identity-candidate-fixture-deploy -p 127.0.0.1:18090:8080 -e SPRING_FLYWAY_ENABLED=false -e TOS_IDENTITY_CANDIDATE_SAFE_MODE=true tos-identity"|\
  *" compose "*" run -d --no-deps --name tos-identity-candidate-fixture-deploy -p 127.0.0.1:18090:8080 tos-identity")
    printf '%s\\n' candidate-identity:start >> "$EVENT_LOG"
    printf '%s\\n' "$CANDIDATE_IDENTITY_CONTAINER_ID"
    ;;
  "docker inspect --format {{.Image}} $CANDIDATE_BACKEND_CONTAINER_ID"|"docker inspect --format {{.Image}} $CANDIDATE_FRONTEND_CONTAINER_ID"|"docker inspect --format {{.Image}} $CANDIDATE_IDENTITY_CONTAINER_ID")
    printf '%s\\n' "$NEW_BUILD_IMAGE_ID"
    ;;
  "docker rm -f $CANDIDATE_BACKEND_CONTAINER_ID")
    printf '%s\\n' candidate-backend:cleanup >> "$EVENT_LOG"
    if [ "$CANDIDATE_CLEANUP_FAILURE_SERVICE" = "backend" ]; then exit 75; fi
    ;;
  "docker rm -f $CANDIDATE_FRONTEND_CONTAINER_ID")
    printf '%s\\n' candidate-frontend:cleanup >> "$EVENT_LOG"
    if [ "$CANDIDATE_CLEANUP_FAILURE_SERVICE" = "frontend" ]; then exit 76; fi
    ;;
  "docker rm -f $CANDIDATE_IDENTITY_CONTAINER_ID")
    printf '%s\\n' candidate-identity:cleanup >> "$EVENT_LOG"
    if [ "$CANDIDATE_CLEANUP_FAILURE_SERVICE" = "identity" ]; then exit 77; fi
    ;;
  "docker rm -f tos-backend-candidate-fixture-deploy")
    printf '%s\\n' candidate-backend:cleanup >> "$EVENT_LOG"
    if [ "$CANDIDATE_CLEANUP_FAILURE_SERVICE" = "backend" ]; then exit 75; fi
    ;;
  "docker rm -f tos-frontend-candidate-fixture-deploy")
    printf '%s\\n' candidate-frontend:cleanup >> "$EVENT_LOG"
    if [ "$CANDIDATE_CLEANUP_FAILURE_SERVICE" = "frontend" ]; then exit 76; fi
    ;;
  "docker rm -f tos-identity-candidate-fixture-deploy")
    printf '%s\\n' candidate-identity:cleanup >> "$EVENT_LOG"
    if [ "$CANDIDATE_CLEANUP_FAILURE_SERVICE" = "identity" ]; then exit 77; fi
    ;;
  "docker inspect tos-backend-candidate-fixture-deploy"|"docker inspect tos-frontend-candidate-fixture-deploy"|"docker inspect tos-identity-candidate-fixture-deploy")
    if [ "$*" = "docker inspect $EXISTING_CANDIDATE_NAME" ]; then exit 0; fi
    exit 1
    ;;
  "docker inspect $CANDIDATE_BACKEND_CONTAINER_ID"|"docker inspect $CANDIDATE_FRONTEND_CONTAINER_ID"|"docker inspect $CANDIDATE_IDENTITY_CONTAINER_ID")
    exit 1
    ;;
  *" compose "*" ps -q run-observer")
    printf '%s\\n' observer-check >> "$EVENT_LOG"
    if [ "$CHANGE_RUN_OBSERVER_AFTER_UP" = "1" ] && [ -f "$UP_MARKER" ]; then
      printf '%s\\n' "$CHANGED_RUN_OBSERVER_CONTAINER_ID"
    else
      printf '%s\\n' "$RUN_OBSERVER_CONTAINER_ID"
    fi
    ;;
  "docker inspect --format {{.Image}} $RUN_OBSERVER_CONTAINER_ID"|"docker inspect --format {{.Image}} $CHANGED_RUN_OBSERVER_CONTAINER_ID")
    printf '%s\\n' "$RUN_OBSERVER_IMAGE_ID"
    ;;
  "docker inspect --format {{.Image}} $FIXTURE_BACKEND_CONTAINER_ID")
    if [ "$FORMAL_IMAGE_DRIFT_SERVICE" = "backend" ]; then printf '%s\\n' "$OLD_CONTAINER_IMAGE_ID"; else printf '%s\\n' "$NEW_BUILD_IMAGE_ID"; fi
    ;;
  "docker inspect --format {{.Image}} $FORMAL_FRONTEND_CONTAINER_ID")
    if [ "$FORMAL_IMAGE_DRIFT_SERVICE" = "frontend" ]; then printf '%s\\n' "$OLD_CONTAINER_IMAGE_ID"; else printf '%s\\n' "$NEW_BUILD_IMAGE_ID"; fi
    ;;
  "docker inspect --format {{.Image}} $FORMAL_IDENTITY_CONTAINER_ID")
    if [ "$FORMAL_IMAGE_DRIFT_SERVICE" = "identity" ]; then printf '%s\\n' "$OLD_CONTAINER_IMAGE_ID"; else printf '%s\\n' "$NEW_BUILD_IMAGE_ID"; fi
    ;;
  *" compose "*" up -d --no-deps tos-backend tos-frontend")
    printf '%s\\n' up-no-deps >> "$EVENT_LOG"
    touch "$UP_MARKER"
    ;;
  "docker compose -f docker-compose.tos.yml images -q tos-frontend")
    printf '%s\\n' "$OLD_CONTAINER_IMAGE_ID"
    ;;
  *" compose "*" up -d "*)
    if [ "$GRACEFUL_ENABLED" = "1" ] && [[ "$*" = *" up -d tos-backend tos-frontend tos-identity" ]]; then
      printf '%s\\n' formal-up >> "$EVENT_LOG"
    else
      printf '%s\\n' up >> "$EVENT_LOG"
    fi
    touch "$UP_MARKER"
    ;;
  *" compose "*" exec -T tos-frontend "*)
    cat >/dev/null
    ;;
  *" compose "*" exec -T tos-backend printenv TOS_FASTAPI_IDENTITY_MODE")
    printf '%s\\n' "$FASTAPI_IDENTITY_MODE"
    ;;
  *"TOS_FASTAPI_PROXY_SECRET"*)
    if [ "$FASTAPI_PROXY_SECRET_LENGTH" -ge 32 ]; then exit 0; fi
    exit 1
    ;;
  "docker compose -f docker-compose.tos.yml ps -q tos-backend")
    printf '%s\\n' container-id >> "$EVENT_LOG"
    printf '%s\\n' "$FIXTURE_BACKEND_CONTAINER_ID"
    ;;
  *" compose "*" ps -q tos-backend")
    printf '%s\\n' container-id >> "$EVENT_LOG"
    printf '%s\\n' "$FIXTURE_BACKEND_CONTAINER_ID"
    ;;
  *" compose "*" ps -q tos-frontend")
    printf '%s\\n' "$FORMAL_FRONTEND_CONTAINER_ID"
    ;;
  *" compose "*" ps -q tos-identity")
    printf '%s\\n' "$FORMAL_IDENTITY_CONTAINER_ID"
    ;;
  "docker inspect $FIXTURE_BACKEND_CONTAINER_ID")
    printf '%s\\n' container-inspect >> "$EVENT_LOG"
    cat "$INSPECT_JSON"
    ;;
  "docker inspect tos-backend")
    printf '%s\\n' container-inspect >> "$EVENT_LOG"
    cat "$INSPECT_JSON"
    ;;
  "docker update --restart=no $FIXTURE_BACKEND_CONTAINER_ID")
    printf '%s\\n' restart-disabled >> "$EVENT_LOG"
    if [ "$CLEANUP_FAILURE_STEP" = "restart-disabled" ]; then
      printf '%s\\n' private-sensitive-cleanup >&2
      exit 70
    fi
    ;;
  "docker stop $FIXTURE_BACKEND_CONTAINER_ID")
    printf '%s\\n' container-stop >> "$EVENT_LOG"
    if [ "$CLEANUP_FAILURE_STEP" = "container-stop" ]; then
      printf '%s\\n' private-sensitive-cleanup >&2
      exit 71
    fi
    ;;
  "docker inspect --format {{.State.Running}} $FIXTURE_BACKEND_CONTAINER_ID")
    printf '%s\\n' stopped-check >> "$EVENT_LOG"
    if [ "$CLEANUP_FAILURE_STEP" = "stopped-check" ]; then
      printf '%s\\n' private-sensitive-cleanup >&2
      exit 72
    fi
    cat "$STOPPED_STATE_FILE"
    ;;
  "docker exec tos-backend printenv TMS_RELEASE_UPDATE_WRITE_TOKEN") exit 1 ;;
  *"tos-fastapi-identity.env"*)
    printf '%s\\n' 'privileged direct FastAPI private environment read is forbidden' >&2
    exit 88
    ;;
  "install -m 0644 "*)
    shift
    /usr/bin/install "$@"
    ;;
  "mv -f -- "*)
    shift
    /usr/bin/mv "$@"
    ;;
  "rm -f -- "*)
    shift
    /usr/bin/rm "$@"
    ;;
  "nginx -t")
    printf '%s\\n' nginx-test >> "$EVENT_LOG"
    ;;
  "systemctl reload nginx")
    mapfile -t active_ports < <(grep -oE '[0-9]+;' "$ACTIVE_UPSTREAM_FILE" | tr -d ';')
    printf 'switch:%s,%s,%s\\n' "\${active_ports[0]}" "\${active_ports[1]}" "\${active_ports[2]}" >> "$EVENT_LOG"
    ;;
  *) exit 0 ;;
esac
`)
  await writeText(join(stubBin, 'docker'), '#!/bin/bash\nexit 0\n')
  await writeText(join(stubBin, 'curl'), successfulDeploymentCurlStub())
  await writeText(join(stubBin, 'flock'), `#!/bin/bash
printf '%s\\n' lock >> "$EVENT_LOG"
exit 0
`)
  await writeText(join(stubBin, 'stat'), `#!/bin/bash
if [ "$1" = "-c" ] && [ "$2" = "%u:%g:%a" ] && [ "$3" = "$FASTAPI_ENV_FILE" ]; then
  printf '%s\\n' "$FASTAPI_ENV_METADATA"
  exit 0
fi
if [ "$1" = "-c" ] && [ "$2" = "%u:%g:%a" ] && [[ "$3" = */backups ]]; then
  printf '%s\\n' '1000:1000:700'
  exit 0
fi
if [ "$1" = "-c" ] && [ "$2" = "%u:%g" ] && [[ "$3" = */deployment ]]; then
  printf '%s\\n' '1000:1000'
  exit 0
fi
if [ "$GRACEFUL_ENABLED" = "1" ] && [ "$1" = "-c" ] && [ "$2" = "%u:%g:%a" ] && [ "$3" = "$ACTIVE_UPSTREAM_FILE" ]; then
  printf '%s\\n' '0:0:644'
  exit 0
fi
exec /usr/bin/stat "$@"
`)
  await writeText(join(stubBin, 'ss'), `#!/bin/bash
port="$(printf '%s' "$*" | sed -n 's/.*sport = :\\([0-9][0-9]*\\).*/\\1/p')"
printf 'drain:%s\\n' "$port" >> "$EVENT_LOG"
if [ "$GRACEFUL_FAIL_STAGE" = "formal-drain" ] && [ "$port" = "18000" ]; then
  printf '127.0.0.1:18000 127.0.0.1:50000\\n'
fi
`)
  await writeText(join(stubBin, 'sleep'), `#!/bin/bash
if [ "$GRACEFUL_ENABLED" = "1" ] && [ "$1" = "1" ]; then exit 0; fi
exec /usr/bin/sleep "$@"
`)
  await writeText(join(stubBin, 'nginx'), '#!/bin/bash\nexit 0\n')
  await writeText(join(stubBin, 'systemctl'), '#!/bin/bash\nexit 0\n')
  await writeText(join(stubBin, 'python3'), `#!/bin/bash
printf '<call>' >> "$PYTHON_ARGV_LOG"
printf '\\t%s' "$@" >> "$PYTHON_ARGV_LOG"
printf '\\n' >> "$PYTHON_ARGV_LOG"
if [ "$FORBID_DIRECT_FASTAPI_ENV_READ" = "1" ]; then
  for argument in "$@"; do
    if [ "$argument" = "$FASTAPI_ENV_FILE" ]; then
      printf '%s\\n' 'direct FastAPI private environment read is forbidden' >&2
      exit 86
    fi
  done
fi
case " $* " in
  *" --input-kind compose "*)
    "$FIXTURE_PYTHON" "$@"
    validator_status=$?
    printf '%s\\n' preflight-validator >> "$EVENT_LOG"
    exit "$validator_status"
    ;;
  *" --input-kind inspect "*)
    "$FIXTURE_PYTHON" "$@"
    validator_status=$?
    printf '%s\\n' runtime-validator >> "$EVENT_LOG"
    exit "$validator_status"
    ;;
esac
exec "$FIXTURE_PYTHON" "$@"
`)
  await writeText(join(stubBin, 'cat'), `#!/bin/bash
if [ "$FORBID_DIRECT_FASTAPI_ENV_READ" = "1" ] && [ "\${1:-}" = "$FASTAPI_ENV_FILE" ]; then
  printf '%s\\n' 'cat: permission denied' >&2
  exit 86
fi
exec /usr/bin/cat "$@"
`)
  await writeText(join(stubBin, 'mkdir'), `#!/bin/bash
if [ "$*" = "-m 700 -- $BACKUP_ROOT" ]; then
  exec /usr/bin/mkdir -p -- "$BACKUP_ROOT"
fi
exec /usr/bin/mkdir "$@"
`)
  await writeText(join(stubBin, 'mv'), `#!/bin/bash
printf '%s\\n' success >> "$EVENT_LOG"
exec /usr/bin/mv "$@"
`)
  await Promise.all([
    chmod(join(stubBin, 'sudo'), 0o755),
    chmod(join(stubBin, 'docker'), 0o755),
    chmod(join(stubBin, 'curl'), 0o755),
    chmod(join(stubBin, 'flock'), 0o755),
    chmod(join(stubBin, 'stat'), 0o755),
    chmod(join(stubBin, 'ss'), 0o755),
    chmod(join(stubBin, 'sleep'), 0o755),
    chmod(join(stubBin, 'nginx'), 0o755),
    chmod(join(stubBin, 'systemctl'), 0o755),
    chmod(join(stubBin, 'python3'), 0o755),
    chmod(join(stubBin, 'cat'), 0o755),
    chmod(join(stubBin, 'mkdir'), 0o755),
    chmod(join(stubBin, 'mv'), 0o755),
  ])

  const shellPaths = Object.fromEntries(
    Object.entries({
      deploymentRoot,
      packageRoot,
      stubBin,
      hostDataDir,
      hostUploadsDir,
      commandLog,
      eventLog,
      pythonArgvLog,
      buildMarker,
      upMarker,
      healthMarker,
      composeJson,
      inspectJson,
      buildImageReferenceFile,
      buildImageIdFile,
      stoppedStateFile,
      packageArtifact,
      backupRoot,
      activeUpstreamFile,
      runObserverEnvFile,
      fastApiEnvFile,
      pythonCommand,
    }).map(([key, value]) => [key, value ? toBashArgumentPath(value) : value]),
  )
  const environment = {
    ...process.env,
    COMMAND_LOG: shellPaths.commandLog,
    EVENT_LOG: shellPaths.eventLog,
    PYTHON_ARGV_LOG: shellPaths.pythonArgvLog,
    BUILD_MARKER: shellPaths.buildMarker,
    UP_MARKER: shellPaths.upMarker,
    HEALTH_MARKER: shellPaths.healthMarker,
    COMPOSE_JSON: shellPaths.composeJson,
    INSPECT_JSON: shellPaths.inspectJson,
    BUILD_IMAGE_REFERENCE_FILE: shellPaths.buildImageReferenceFile,
    BUILD_IMAGE_ID_FILE: shellPaths.buildImageIdFile,
    STOPPED_STATE_FILE: shellPaths.stoppedStateFile,
    NEW_BUILD_IMAGE_REFERENCE: newBuildImageReference,
    NEW_BUILD_IMAGE_ID: newBuildImageId,
    OLD_CONTAINER_IMAGE_ID: oldContainerImageId,
    FIXTURE_BACKEND_CONTAINER_ID: backendContainerId,
    CANDIDATE_BACKEND_CONTAINER_ID: candidateBackendContainerId,
    CANDIDATE_FRONTEND_CONTAINER_ID: candidateFrontendContainerId,
    CANDIDATE_IDENTITY_CONTAINER_ID: candidateIdentityContainerId,
    FORMAL_FRONTEND_CONTAINER_ID: formalFrontendContainerId,
    FORMAL_IDENTITY_CONTAINER_ID: formalIdentityContainerId,
    RUN_OBSERVER_CONTAINER_ID: runObserverContainerId,
    CHANGED_RUN_OBSERVER_CONTAINER_ID: changedRunObserverContainerId,
    RUN_OBSERVER_IMAGE_ID: runObserverImageId,
    CHANGE_RUN_OBSERVER_AFTER_UP: changeRunObserverAfterUp ? '1' : '0',
    FORMAL_IMAGE_DRIFT_SERVICE: formalImageDriftService,
    ACTIVE_UPSTREAM_FILE: shellPaths.activeUpstreamFile,
    FASTAPI_ENV_FILE: shellPaths.fastApiEnvFile,
    BACKUP_ROOT: shellPaths.backupRoot,
    DEPLOYMENT_ROOT: shellPaths.deploymentRoot,
    FORBID_DIRECT_FASTAPI_ENV_READ: forbidDirectFastApiEnvRead ? '1' : '0',
    FASTAPI_COMPOSE_FAILURE: fastApiComposeFailure ? '1' : '0',
    FASTAPI_COMPOSE_ERROR: fastApiComposeError,
    FASTAPI_ENV_METADATA: fastApiEnvMetadata,
    FASTAPI_IDENTITY_MODE: fastApiIdentityMode,
    FASTAPI_PROXY_SECRET_LENGTH: String(fastApiProxySecret?.length ?? 0),
    GRACEFUL_ENABLED: graceful ? '1' : '0',
    CANDIDATE_VALIDATION_ENABLED: validateCandidatesBeforeSwitch ? '1' : '0',
    GRACEFUL_FAIL_STAGE: gracefulFailStage,
    CLEANUP_FAILURE_STEP: cleanupFailureStep,
    CANDIDATE_CLEANUP_FAILURE_SERVICE: candidateCleanupFailureService,
    EXISTING_CANDIDATE_NAME: existingCandidateName,
    COMPOSE_PREFLIGHT_DELAY: composePreflightDelay,
    FIXTURE_PYTHON: shellPaths.pythonCommand,
    PATH: process.platform === 'win32'
      ? `${toBashPath(bashCommand, stubBin)}:${bashUtilityPath}:/usr/bin:/bin`
      : `${shellPaths.stubBin}:${process.env.PATH ?? ''}`,
    TOS_ROOT: shellPaths.deploymentRoot,
    TOS_BACKEND_APPROVED_HOST_ROOT: deploymentRoot,
    TOS_BACKEND_HOST_DATA_DIR: hostDataDir,
    TOS_BACKEND_CONTAINER_DATA_DIR: containerDataDir,
    TOS_BACKEND_VALIDATE_PERSISTENCE: validatePersistence,
    TOS_BACKEND_VALIDATE_SHARED_UPLOADS: validateSharedUploads,
    TOS_VERIFY_RETRIES: '1',
    TOS_VERIFY_DELAY: '0',
    TMPDIR: toBashArgumentPath(fixtureRoot),
    MSYS2_ARG_CONV_EXCL: '/app',
    DEPLOY_ID: 'fixture-deploy',
    PKG: shellPaths.packageArtifact,
    TOS_GRACEFUL_DEPLOY_ENABLED: graceful ? '1' : '0',
    TOS_VALIDATE_CANDIDATES_BEFORE_SWITCH: validateCandidatesBeforeSwitch ? '1' : '0',
    TOS_RUN_OBSERVER_ENABLED: preserveRunObserver ? '1' : '0',
    TOS_PRESERVE_RUN_OBSERVER: preserveRunObserver ? '1' : '0',
    TOS_RUN_OBSERVER_ENV_FILE: 'deploy/private/run-observer.env',
    TOS_ENABLE_FASTAPI_IDENTITY: enableFastApiIdentity ? '1' : '0',
    TOS_GRACEFUL_BACKEND_CANDIDATE_PORT: candidateBackendPort,
    TOS_GRACEFUL_ACTIVE_UPSTREAM_FILE: shellPaths.activeUpstreamFile,
    TOS_GRACEFUL_DRAIN_TIMEOUT_SECONDS: '60',
    TOS_PORTAL_PUBLIC_URL: 'https://tos.example.test/',
    TOS_IDENTITY_PUBLIC_BASE_URL: 'https://identity.example.test/',
    TOS_IDENTITY_LOCAL_READINESS_URL: `http://127.0.0.1:${graceful ? '18089' : '18088'}/actuator/health/readiness`,
    TOS_CLOUDREVE_PUBLIC_BASE_URL: 'https://files.example.test/',
  }
  if (shellPaths.hostUploadsDir) {
    environment.TOS_BACKEND_HOST_UPLOADS_DIR = hostUploadsDir
  } else {
    delete environment.TOS_BACKEND_HOST_UPLOADS_DIR
  }
  if (validatePersistence === null) {
    delete environment.TOS_BACKEND_VALIDATE_PERSISTENCE
  }

  const result = spawnSync(
    bashCommand,
    [
      '-c',
      'export PATH="$1:$2:/usr/bin:/bin"; exec /usr/bin/bash "$3"',
      'fixture',
      toBashPath(bashCommand, stubBin),
      bashUtilityPath,
      `${shellPaths.packageRoot}/deploy/apply-server-update.sh`,
    ],
    {
      cwd: deploymentRoot,
      encoding: 'utf8',
      env: environment,
    },
  )
  return {
    result,
    fixtureRoot,
    deploymentRoot,
    packageRoot,
    commandLog,
    eventLog,
    pythonArgvLog,
    buildMarker,
    upMarker,
    healthMarker,
    activeUpstreamFile,
    fastApiEnvFile,
  }
}

function extractBeijingApplyRemoteScript(deployScript) {
  const match = deployScript.match(
    /\$applyRemoteScript = @'\r?\n([\s\S]*?)\r?\n'@\r?\nInvoke-RemoteBashScript -RemoteTarget \$remoteTarget -ScriptText \$applyRemoteScript/,
  )
  assert(match, 'Beijing remote apply script was not found')
  return match[1]
}

async function runBeijingApplyFixture(testContext, {
  portalPublicUrl = 'https://tos.example.test/',
  identityPublicBaseUrl = 'https://identity.example.test/',
  cloudrevePublicBaseUrl = 'https://files.example.test/',
  allowSameOriginCloudreve = false,
  allowInsecureHttp = false,
} = {}) {
  const bashCommand = resolveBehaviorBashCommand()
  const pythonCommand = resolveFixturePython()
  assert(bashCommand, 'A native Bash runtime is required for the Beijing behavior fixture')
  assert(pythonCommand, 'Python is required for the Beijing behavior fixture')
  const bashUtilityPath = resolveBehaviorBashUtilityPath(bashCommand)
  assert(bashUtilityPath, 'The Bash fixture requires core utilities such as cp')

  const fixtureRoot = await mkdtemp(join(process.cwd(), '.tmp-tos-beijing-apply-'))
  testContext.after(() => rm(fixtureRoot, { recursive: true, force: true }))
  const packageTemplateRoot = join(fixtureRoot, 'package-template')
  const remoteSourceDir = join(fixtureRoot, 'source')
  const remoteDeployDir = join(fixtureRoot, 'deployment')
  const stubBin = join(fixtureRoot, 'bin')
  const packageName = 'tos-server-update-fixture.tar.gz'
  const sourcePackage = join(remoteSourceDir, 'release', 'server', packageName)
  const hostDataDir = join(remoteDeployDir, 'backend-data')
  const composeJson = join(fixtureRoot, 'compose.json')
  const inspectJson = join(fixtureRoot, 'inspect.json')
  const pythonArgvLog = join(fixtureRoot, 'python-argv.log')
  const commandLog = join(fixtureRoot, 'sudo.log')
  const curlUrlLog = join(fixtureRoot, 'curl-urls.log')
  const backupRoot = join(remoteDeployDir, 'backups')
  const buildImageReferenceFile = join(fixtureRoot, 'build-image-reference.txt')
  const buildImageIdFile = join(fixtureRoot, 'build-image-id.txt')

  await createApplyPackageSkeleton(packageTemplateRoot)
  await createDeploymentSkeleton(remoteDeployDir)
  if (allowSameOriginCloudreve) {
    await writeText(
      join(remoteDeployDir, 'deploy', 'private', 'run-observer.env'),
      `RUN_OBSERVER_SOURCE_AGENT_TOKEN=${'r'.repeat(48)}\n`,
    )
    const fastApiEnvironmentFile = join(remoteDeployDir, 'private', 'tos-fastapi-identity.env')
    await writeText(
      fastApiEnvironmentFile,
      `TOS_FASTAPI_IDENTITY_MODE=server\nTOS_FASTAPI_PROXY_SECRET=${'s'.repeat(48)}\n`,
    )
    await chmod(fastApiEnvironmentFile, 0o600)
  }
  await writeText(sourcePackage, 'fixture archive\n')
  await writeText(buildImageReferenceFile, `${newBuildImageReference}\n`)
  await writeText(buildImageIdFile, `${newBuildImageId}\n`)
  await mkdir(hostDataDir, { recursive: true })
  const jsonHostDataDir = process.platform === 'win32' ? hostDataDir : await realpath(hostDataDir)
  await writeJson(composeJson, createComposeDocument({
    hostDataDir: jsonHostDataDir,
    hostUploadsDir: null,
    containerDataDir: '/app/backend-data',
    fastApiIdentity: allowSameOriginCloudreve,
  }))
  await writeJson(inspectJson, createInspectDocument({
    hostDataDir: jsonHostDataDir,
    hostUploadsDir: null,
    containerDataDir: '/app/backend-data',
    imageId: newBuildImageId,
  }))

  await writeText(join(stubBin, 'tar'), `#!/bin/bash
work_dir=""
while [ "$#" -gt 0 ]; do
  if [ "$1" = "-C" ]; then
    shift
    work_dir="$1"
  fi
  shift
done
mkdir -p "$work_dir"
cp -a "$PACKAGE_TEMPLATE_DIR/." "$work_dir/"
`)
  await writeText(join(stubBin, 'sudo'), `#!/bin/bash
if [ "\${1:-}" = "env" ]; then
  printf '%s\\n' 'sudo env is forbidden in the daily Beijing deployment fixture' >&2
  exit 97
fi
printf '%s\\n' "$*" >> "$COMMAND_LOG"
if [[ "$*" == *"printenv TOS_FASTAPI_IDENTITY_MODE"* ]]; then
  printf '%s\\n' server
  exit 0
fi
if [[ "$*" == *"TOS_FASTAPI_PROXY_SECRET"* ]]; then exit 0; fi
case "$*" in
  *" compose "*" config --services")
    printf '%s\\n' tos-backend tos-frontend tos-identity
    if [[ "$*" == *"--profile run-observer"* ]]; then printf '%s\\n' run-observer; fi
    ;;
  *" compose "*" config --format json") cat "$COMPOSE_JSON" ;;
  *" compose "*" build "*) : ;;
  *" compose "*" config --images tos-backend") cat "$BUILD_IMAGE_REFERENCE_FILE" ;;
  "docker image inspect --format {{.Id}} $NEW_BUILD_IMAGE_REFERENCE") cat "$BUILD_IMAGE_ID_FILE" ;;
  *" compose "*" images -q tos-backend") printf '%s\\n' "$OLD_CONTAINER_IMAGE_ID" ;;
  *" compose "*" images -q tos-frontend") printf '%s\\n' "$OLD_CONTAINER_IMAGE_ID" ;;
  *" compose "*" up -d "*) : ;;
  *" compose "*" exec -T tos-frontend "*) cat >/dev/null ;;
  *" compose "*" ps -q tos-backend") printf '%s\\n' "$FIXTURE_BACKEND_CONTAINER_ID" ;;
  "docker inspect $FIXTURE_BACKEND_CONTAINER_ID") cat "$INSPECT_JSON" ;;
  "docker inspect tos-backend") cat "$INSPECT_JSON" ;;
  "docker exec tos-backend printenv TMS_BACKEND_DATA_DIR") printf '%s\\n' '/app/backend-data' ;;
  "docker exec tos-backend printenv TOS_RELEASE_UPDATE_WRITE_TOKEN") exit 1 ;;
  *) exit 0 ;;
esac
`)
  await writeText(join(stubBin, 'docker'), '#!/bin/bash\nexit 0\n')
  await writeText(join(stubBin, 'curl'), successfulDeploymentCurlStub())
  await writeText(join(stubBin, 'python3'), `#!/bin/bash
set -o pipefail
printf '<call>' >> "$PYTHON_ARGV_LOG"
printf '\\t%s' "$@" >> "$PYTHON_ARGV_LOG"
printf '\\n' >> "$PYTHON_ARGV_LOG"
"$FIXTURE_PYTHON" "$@" | tr -d '\\r'
`)
  await writeText(join(stubBin, 'stat'), `#!/bin/bash
if [ "$1" = "-c" ] && [ "$2" = "%u:%g:%a" ] && [[ "$3" = */private/tos-fastapi-identity.env ]]; then
  printf '%s\\n' '0:0:600'
  exit 0
fi
if [ "$1" = "-c" ] && [ "$2" = "%u:%g:%a" ] && [[ "$3" = */backups ]]; then
  printf '%s\\n' '1000:1000:700'
  exit 0
fi
if [ "$1" = "-c" ] && [ "$2" = "%u:%g" ] && [[ "$3" = */deployment ]]; then
  printf '%s\\n' '1000:1000'
  exit 0
fi
exec /usr/bin/stat "$@"
`)
  await writeText(join(stubBin, 'mkdir'), `#!/bin/bash
if [ "$*" = "-m 700 -- $BACKUP_ROOT" ]; then
  exec /usr/bin/mkdir -p -- "$BACKUP_ROOT"
fi
exec /usr/bin/mkdir "$@"
`)
  await Promise.all(['tar', 'sudo', 'docker', 'curl', 'python3', 'stat', 'mkdir'].map(
    (file) => chmod(join(stubBin, file), 0o755),
  ))

  const productionScript = await readFile(
    new URL('../server/deploy-beijing-from-local.ps1.txt', import.meta.url),
    'utf8',
  )
  const applyRemoteScript = extractBeijingApplyRemoteScript(productionScript).replace(/\r\n?/g, '\n')
  const remoteScriptPath = join(fixtureRoot, 'apply-remote.sh')
  await writeText(remoteScriptPath, applyRemoteScript)
  await chmod(remoteScriptPath, 0o755)

  const shellPaths = Object.fromEntries(
    Object.entries({
      packageTemplateRoot,
      remoteSourceDir,
      remoteDeployDir,
      stubBin,
      composeJson,
      inspectJson,
      pythonArgvLog,
      commandLog,
      curlUrlLog,
      backupRoot,
      buildImageReferenceFile,
      buildImageIdFile,
      pythonCommand,
      remoteScriptPath,
    }).map(([key, value]) => [key, toBashArgumentPath(value)]),
  )
  const environment = {
    ...process.env,
    PACKAGE_TEMPLATE_DIR: shellPaths.packageTemplateRoot,
    COMPOSE_JSON: shellPaths.composeJson,
    INSPECT_JSON: shellPaths.inspectJson,
    PYTHON_ARGV_LOG: shellPaths.pythonArgvLog,
    COMMAND_LOG: shellPaths.commandLog,
    CURL_URL_LOG: shellPaths.curlUrlLog,
    BUILD_IMAGE_REFERENCE_FILE: shellPaths.buildImageReferenceFile,
    BUILD_IMAGE_ID_FILE: shellPaths.buildImageIdFile,
    NEW_BUILD_IMAGE_REFERENCE: newBuildImageReference,
    OLD_CONTAINER_IMAGE_ID: oldContainerImageId,
    FIXTURE_BACKEND_CONTAINER_ID: backendContainerId,
    FIXTURE_PYTHON: shellPaths.pythonCommand,
    BACKUP_ROOT: shellPaths.backupRoot,
    REMOTE_DEPLOY_DIR: shellPaths.remoteDeployDir,
    PATH: process.platform === 'win32'
      ? `${toBashPath(bashCommand, stubBin)}:${bashUtilityPath}:/usr/bin:/bin`
      : `${shellPaths.stubBin}:${process.env.PATH ?? ''}`,
    MSYS2_ARG_CONV_EXCL: '/app',
    TOS_VERIFY_RETRIES: '1',
    TOS_VERIFY_DELAY: '0',
    TMPDIR: toBashArgumentPath(fixtureRoot),
  }
  delete environment.TOS_BACKEND_VALIDATE_SHARED_UPLOADS
  delete environment.TOS_BACKEND_HOST_DATA_DIR
  delete environment.TOS_BACKEND_HOST_UPLOADS_DIR
  delete environment.TOS_BACKEND_CONTAINER_DATA_DIR

  const result = spawnSync(
    bashCommand,
    [
      '-c',
      'export PATH="$1:$2:/usr/bin:/bin"; exec /usr/bin/bash "$3" "${@:4}"',
      'fixture',
      toBashPath(bashCommand, stubBin),
      bashUtilityPath,
      shellPaths.remoteScriptPath,
      packageName,
      shellPaths.remoteSourceDir,
      shellPaths.remoteDeployDir,
      '0',
      Buffer.from(portalPublicUrl, 'utf8').toString('base64'),
      Buffer.from(identityPublicBaseUrl, 'utf8').toString('base64'),
      Buffer.from(cloudrevePublicBaseUrl, 'utf8').toString('base64'),
      allowSameOriginCloudreve ? '1' : '0',
      allowInsecureHttp ? '1' : '0',
      '0',
      '0',
      '0',
    ],
    {
      cwd: remoteDeployDir,
      encoding: 'utf8',
      env: environment,
    },
  )
  return { result, pythonArgvLog, commandLog, curlUrlLog }
}

const gitInfo = {
  remote: 'http://172.16.48.208:3001/luenthai-ai/TOS.git',
  branch: 'codex/tos-ai-workflow',
  commit: '4e1c3e5b8f0d6123456789012345678901234567',
  shortSha: '4e1c3e5',
  dirty: false,
}

test('graceful upstream configurator is dry-run by default and rewrites only approved TOS origins', async (testContext) => {
  const fixture = await runGracefulNginxConfiguratorFixture(testContext)
  if (!fixture) return

  assert.equal(fixture.result.status, 0, fixture.result.stderr)
  assert.match(fixture.result.stdout, /dry-run/i)
  assert.equal(await readFile(fixture.siteFile, 'utf8'), fixture.originalSite)
  assert.equal(existsSync(fixture.upstreamFile), false)
})

test('graceful upstream configurator applies named backend, frontend, and identity upstreams without changing Cloudreve', async (testContext) => {
  const fixture = await runGracefulNginxConfiguratorFixture(testContext, { apply: true })
  if (!fixture) return

  assert.equal(fixture.result.status, 0, fixture.result.stderr)
  const rewrittenSite = await readFile(fixture.siteFile, 'utf8')
  assert.match(rewrittenSite, /proxy_pass http:\/\/tos_backend_active;/)
  assert.match(rewrittenSite, /proxy_pass http:\/\/tos_frontend_active;/)
  assert.match(rewrittenSite, /proxy_pass http:\/\/tos-identity-active;/)
  assert.match(rewrittenSite, /proxy_pass http:\/\/127\.0\.0\.1:15212;/)
  assert.doesNotMatch(rewrittenSite, /http:\/\/127\.0\.0\.1:180(?:00|80|89)/)
  const upstreamConfig = await readFile(fixture.upstreamFile, 'utf8')
  assert.match(upstreamConfig, /upstream tos_backend_active[\s\S]*127\.0\.0\.1:18000/)
  assert.match(upstreamConfig, /upstream tos_frontend_active[\s\S]*127\.0\.0\.1:18080/)
  assert.match(upstreamConfig, /upstream tos-identity-active[\s\S]*127\.0\.0\.1:18089/)
  const events = await readEventLog(fixture.eventLog)
  assert.equal(events.includes('nginx-test'), true)
  assert.equal(events.includes('systemctl reload nginx'), true)
})

test('graceful upstream configurator uses an RFC-valid identity host for auth subrequests', async (testContext) => {
  const originalSite = `server {
    location /tos/desktop-api/ { proxy_pass http://127.0.0.1:18000; }
    location /tos/ { proxy_pass http://127.0.0.1:18080; }
    location = /_tos_identity_authz {
        proxy_pass http://127.0.0.1:18089/api/v1/authz;
    }
}
`
  const fixture = await runGracefulNginxConfiguratorFixture(testContext, {
    apply: true,
    siteContent: originalSite,
  })
  if (!fixture) return

  assert.equal(fixture.result.status, 0, fixture.result.stderr)
  const rewrittenSite = await readFile(fixture.siteFile, 'utf8')
  assert.match(rewrittenSite, /proxy_pass http:\/\/tos-identity-active\/api\/v1\/authz;/)
  assert.doesNotMatch(rewrittenSite, /tos_identity_active/)
  const upstreamConfig = await readFile(fixture.upstreamFile, 'utf8')
  assert.match(upstreamConfig, /upstream tos-identity-active[\s\S]*127\.0\.0\.1:18089/)
})

test('graceful upstream configurator rejects a missing identity origin without mutation', async (testContext) => {
  const originalSite = `server {
    location /tos/desktop-api/ { proxy_pass http://127.0.0.1:18000; }
    location /tos/ { proxy_pass http://127.0.0.1:18080; }
    location /cloudreve/ { proxy_pass http://127.0.0.1:15212; }
}
`
  const fixture = await runGracefulNginxConfiguratorFixture(testContext, {
    apply: true,
    siteContent: originalSite,
  })
  if (!fixture) return

  assert.notEqual(fixture.result.status, 0)
  assert.equal(await readFile(fixture.siteFile, 'utf8'), originalSite)
  assert.equal(existsSync(fixture.upstreamFile), false)
  assert.equal(existsSync(fixture.eventLog), false)
})

test('graceful upstream configurator upgrades an existing backend and frontend setup with identity', async (testContext) => {
  const originalSite = `server {
    location /tos/desktop-api/ { proxy_pass http://tos_backend_active; }
    location /tos/ { proxy_pass http://tos_frontend_active; }
    location /identity/ { proxy_pass http://127.0.0.1:18089; }
    location /cloudreve/ { proxy_pass http://127.0.0.1:15212; }
}
`
  const fixture = await runGracefulNginxConfiguratorFixture(testContext, {
    apply: true,
    siteContent: originalSite,
  })
  if (!fixture) return

  assert.equal(fixture.result.status, 0, fixture.result.stderr)
  const rewrittenSite = await readFile(fixture.siteFile, 'utf8')
  assert.match(rewrittenSite, /proxy_pass http:\/\/tos_backend_active;/)
  assert.match(rewrittenSite, /proxy_pass http:\/\/tos_frontend_active;/)
  assert.match(rewrittenSite, /proxy_pass http:\/\/tos-identity-active;/)
  assert.doesNotMatch(rewrittenSite, /http:\/\/127\.0\.0\.1:180(?:00|80|89)/)
  const upstreamConfig = await readFile(fixture.upstreamFile, 'utf8')
  assert.match(upstreamConfig, /upstream tos-identity-active[\s\S]*127\.0\.0\.1:18089/)
})

test('graceful upstream configurator rejects missing approved origins without mutation', async (testContext) => {
  const originalSite = `server {
    location /tos/desktop-api/ { proxy_pass http://127.0.0.1:18000; }
    location /identity/ { proxy_pass http://127.0.0.1:18089; }
}
`
  const fixture = await runGracefulNginxConfiguratorFixture(testContext, {
    apply: true,
    siteContent: originalSite,
  })
  if (!fixture) return

  assert.notEqual(fixture.result.status, 0)
  assert.equal(await readFile(fixture.siteFile, 'utf8'), originalSite)
  assert.equal(existsSync(fixture.upstreamFile), false)
  assert.equal(existsSync(fixture.eventLog), false)
})

test('graceful upstream configurator rejects a symlink site without mutation', async (testContext) => {
  const fixture = await runGracefulNginxConfiguratorFixture(testContext, {
    apply: true,
    siteSymlink: true,
  })
  if (!fixture) return

  assert.notEqual(fixture.result.status, 0)
  assert.equal(await readFile(fixture.realSiteFile, 'utf8'), fixture.originalSite)
  assert.equal(existsSync(fixture.upstreamFile), false)
  assert.equal(existsSync(fixture.eventLog), false)
})

test('graceful upstream configurator rolls back both files when nginx validation fails', async (testContext) => {
  const fixture = await runGracefulNginxConfiguratorFixture(testContext, {
    apply: true,
    nginxExitCode: 1,
  })
  if (!fixture) return

  assert.notEqual(fixture.result.status, 0)
  assert.equal(await readFile(fixture.siteFile, 'utf8'), fixture.originalSite)
  assert.equal(existsSync(fixture.upstreamFile), false)
  const events = await readEventLog(fixture.eventLog)
  assert.equal(events.filter((event) => event === 'nginx-test').length, 2)
  assert.equal(events.some((event) => event === 'systemctl reload nginx'), false)
})

test('graceful deploy validates configuration and rejects a held deployment lock before side effects', async (testContext) => {
  const fixture = await runGracefulDeployLibFixture(
    testContext,
    'graceful_validate_configuration && graceful_acquire_lock',
    { lockExitCode: 1 },
  )
  if (!fixture) return

  assert.notEqual(fixture.result.status, 0)
  assert.deepEqual(await readEventLog(fixture.eventLog), ['lock-attempt'])
})

test('graceful deploy accepts only drain timeout 60 through 7200', async (testContext) => {
  const fixture = await runGracefulDeployLibFixture(
    testContext,
    `for value in 59 7201 +60 60s empty; do
      if [ "$value" = empty ]; then TOS_GRACEFUL_DRAIN_TIMEOUT_SECONDS=""; else TOS_GRACEFUL_DRAIN_TIMEOUT_SECONDS="$value"; fi
      if graceful_validate_configuration >/dev/null 2>&1; then exit 90; fi
    done
    TOS_GRACEFUL_DRAIN_TIMEOUT_SECONDS=60
    graceful_validate_configuration
    TOS_GRACEFUL_DRAIN_TIMEOUT_SECONDS=7200
    graceful_validate_configuration`,
  )
  if (!fixture) return

  assert.equal(fixture.result.status, 0, fixture.result.stderr)
})

test('graceful deploy upstream switch restores the original file when nginx validation fails', async (testContext) => {
  const fixture = await runGracefulDeployLibFixture(
    testContext,
    'graceful_switch_upstreams 18001 18081 18090',
    { nginxExitCode: 1 },
  )
  if (!fixture) return

  assert.notEqual(fixture.result.status, 0)
  const activeConfig = await readFile(fixture.activeUpstreamFile, 'utf8')
  assert.match(activeConfig, /127\.0\.0\.1:18000/)
  assert.match(activeConfig, /127\.0\.0\.1:18080/)
  assert.match(activeConfig, /127\.0\.0\.1:18089/)
  assert.doesNotMatch(activeConfig, /127\.0\.0\.1:18001|127\.0\.0\.1:18081|127\.0\.0\.1:18090/)
  const events = await readEventLog(fixture.eventLog)
  assert.equal(events.filter((event) => event === 'nginx-test').length, 2)
  assert.equal(events.includes('systemctl reload nginx'), false)
})

test('graceful deploy switches the complete backend, frontend, and identity upstream triplet', async (testContext) => {
  const fixture = await runGracefulDeployLibFixture(
    testContext,
    'graceful_switch_upstreams 18001 18081 18090',
  )
  if (!fixture) return

  assert.equal(fixture.result.status, 0, fixture.result.stderr)
  const activeConfig = await readFile(fixture.activeUpstreamFile, 'utf8')
  assert.match(activeConfig, /127\.0\.0\.1:18001/)
  assert.match(activeConfig, /127\.0\.0\.1:18081/)
  assert.match(activeConfig, /127\.0\.0\.1:18090/)
  assert.doesNotMatch(activeConfig, /127\.0\.0\.1:18000|127\.0\.0\.1:18080|127\.0\.0\.1:18089/)
})

test('graceful deploy rejects a mixed formal and candidate upstream triplet', async (testContext) => {
  const fixture = await runGracefulDeployLibFixture(
    testContext,
    `if graceful_switch_upstreams 18001 18081 18089; then exit 90; fi
    graceful_assert_active_ports 18000 18080 18089`,
  )
  if (!fixture) return

  assert.equal(fixture.result.status, 0, fixture.result.stderr)
  const activeConfig = await readFile(fixture.activeUpstreamFile, 'utf8')
  assert.match(activeConfig, /127\.0\.0\.1:18000/)
  assert.match(activeConfig, /127\.0\.0\.1:18080/)
  assert.match(activeConfig, /127\.0\.0\.1:18089/)
  assert.equal(existsSync(fixture.eventLog), false)
})

test('graceful deploy rejects a candidate whose image id differs from the built service image', async (testContext) => {
  const fixture = await runGracefulDeployLibFixture(
    testContext,
    `candidate_id=""
    graceful_start_candidate tos-backend tos-backend-candidate-fixture 18001 8000 ${newBuildImageId} candidate_id`,
    { candidateImageId: oldContainerImageId },
  )
  if (!fixture) return

  assert.notEqual(fixture.result.status, 0)
  const events = await readEventLog(fixture.eventLog)
  assert.equal(events.includes(`docker rm -f ${'d'.repeat(64)}`), true)
  assert.equal(events.some((event) => event.startsWith('systemctl ')), false)
})

test('graceful deploy starts and verifies an identity candidate from the exact built image', async (testContext) => {
  const fixture = await runGracefulDeployLibFixture(
    testContext,
    `identity_image_id=""
    graceful_resolve_service_image_id tos-identity identity_image_id
    [ "$identity_image_id" = "${newBuildImageId}" ]
    identity_candidate_id=""
    graceful_start_candidate tos-identity tos-identity-candidate-fixture 18090 8080 "$identity_image_id" identity_candidate_id
    graceful_verify_identity 18090`,
  )
  if (!fixture) return

  assert.equal(fixture.result.status, 0, fixture.result.stderr)
  const events = await readEventLog(fixture.eventLog)
  assert.equal(events.includes('docker image inspect --format {{.Id}} tos-identity-prebuilt:latest'), true)
  assert.equal(events.some((event) => event.includes('compose run -d --no-deps --name tos-identity-candidate-fixture -p 127.0.0.1:18090:8080 tos-identity')), true)
})

test('graceful deploy rejects an identity candidate whose image id differs from the built service image', async (testContext) => {
  const fixture = await runGracefulDeployLibFixture(
    testContext,
    `candidate_id=""
    graceful_start_candidate tos-identity tos-identity-candidate-fixture 18090 8080 ${newBuildImageId} candidate_id`,
    { candidateImageId: oldContainerImageId },
  )
  if (!fixture) return

  assert.notEqual(fixture.result.status, 0)
  const events = await readEventLog(fixture.eventLog)
  assert.equal(events.includes(`docker rm -f ${'d'.repeat(64)}`), true)
  assert.equal(events.some((event) => event.startsWith('systemctl ')), false)
})

test('graceful deploy verifies candidate health and resolves the exact service image id', async (testContext) => {
  const fixture = await runGracefulDeployLibFixture(
    testContext,
    `backend_image_id=""
    graceful_resolve_service_image_id tos-backend backend_image_id
    [ "$backend_image_id" = "${newBuildImageId}" ]
    graceful_verify_backend 18001 1.2.3
    graceful_verify_frontend 18081`,
  )
  if (!fixture) return

  assert.equal(fixture.result.status, 0, fixture.result.stderr)
  const events = await readEventLog(fixture.eventLog)
  assert.equal(events.includes('compose config --format json'), true)
  assert.equal(events.includes('docker image inspect --format {{.Id}} tos-tos-backend'), true)
  assert.equal(events.some((event) => event.includes('compose images -q')), false)
})

test('graceful deploy drain waits for established connections to reach zero', async (testContext) => {
  const fixture = await runGracefulDeployLibFixture(
    testContext,
    'graceful_wait_for_drain backend 18000',
    { establishedCounts: [1, 1, 0] },
  )
  if (!fixture) return

  assert.equal(fixture.result.status, 0, fixture.result.stderr)
  assert.deepEqual(await readEventLog(fixture.eventLog), [
    'ss:18000:1',
    'sleep:1',
    'ss:18000:1',
    'sleep:1',
    'ss:18000:0',
  ])
})

test('graceful deploy writes a minimal atomic state file with mode 0600', async (testContext) => {
  const fixture = await runGracefulDeployLibFixture(
    testContext,
    `graceful_write_state candidate-active 18001 18081 18090 ${'d'.repeat(64)} ${'e'.repeat(64)} ${'f'.repeat(64)} ${newBuildImageId} sha256:${'a'.repeat(64)} sha256:${'b'.repeat(64)}`,
  )
  if (!fixture) return

  assert.equal(fixture.result.status, 0, fixture.result.stderr)
  assert.equal((await readFile(fixture.stateModeFile, 'utf8')).trim(), '600')
  const state = JSON.parse(await readFile(fixture.stateFile, 'utf8'))
  assert.deepEqual(Object.keys(state).sort(), [
    'backend_container_id',
    'backend_image_id',
    'backend_port',
    'deploy_id',
    'frontend_container_id',
    'frontend_image_id',
    'frontend_port',
    'identity_container_id',
    'identity_image_id',
    'identity_port',
    'phase',
    'schema',
  ])
  assert.equal(state.schema, 2)
  assert.equal(state.deploy_id, 'fixture-deploy')
  assert.equal(state.phase, 'candidate-active')
  assert.equal(state.backend_port, 18001)
  assert.equal(state.identity_port, 18090)
  assert.equal(state.identity_container_id, 'f'.repeat(64))
})

test('graceful server apply switches only after candidate readiness and drains before formal recreate', async (testContext) => {
  const fixture = await runServerApplyFixture(testContext, {
    graceful: true,
  })

  assert.equal(fixture.result.status, 0, fixture.result.stderr)
  const events = await readEventLog(fixture.eventLog)
  assertEventsInOrder(events, [
    'lock',
    'build',
    'identity-build',
    'candidate-backend:start',
    'candidate-frontend:start',
    'candidate-identity:start',
    'candidate-backend:ready',
    'candidate-frontend:ready',
    'candidate-identity:ready',
    'switch:18001,18081,18090',
    'public-probe',
    'public-identity-probe',
    'drain:18000',
    'drain:18080',
    'drain:18089',
    'formal-up',
    'formal-backend:ready',
    'formal-frontend:ready',
    'formal-identity:ready',
    'runtime-validator',
    'switch:18000,18080,18089',
    'public-probe',
    'public-identity-probe',
    'drain:18001',
    'drain:18081',
    'drain:18090',
    'candidate-backend:cleanup',
    'candidate-frontend:cleanup',
    'candidate-identity:cleanup',
  ])
  const activeConfig = await readFile(fixture.activeUpstreamFile, 'utf8')
  assert.match(activeConfig, /127\.0\.0\.1:18000/)
  assert.match(activeConfig, /127\.0\.0\.1:18080/)
  assert.match(activeConfig, /127\.0\.0\.1:18089/)
})

test('non-graceful server apply validates all candidates before replacing formal services', async (testContext) => {
  const fixture = await runServerApplyFixture(testContext, {
    validateCandidatesBeforeSwitch: true,
    createActiveUpstreamFile: false,
  })

  assert.equal(fixture.result.status, 0, fixture.result.stderr)
  const events = await readEventLog(fixture.eventLog)
  assertEventsInOrder(events, [
    'lock',
    'build',
    'identity-build',
    'candidate-backend:start',
    'candidate-frontend:start',
    'candidate-identity:start',
    'candidate-backend:ready',
    'candidate-frontend:ready',
    'candidate-identity:ready',
    'candidate-backend:cleanup',
    'candidate-frontend:cleanup',
    'candidate-identity:cleanup',
    'up',
  ])
  assert.equal(events.includes('nginx-test'), false)
  assert.equal(events.some((event) => event.startsWith('switch:')), false)
})

test('candidate-validated deployment rejects a formal container using a different image', async (testContext) => {
  const fixture = await runServerApplyFixture(testContext, {
    validateCandidatesBeforeSwitch: true,
    createActiveUpstreamFile: false,
    formalImageDriftService: 'frontend',
  })

  assert.notEqual(fixture.result.status, 0)
  assert.match(fixture.result.stderr, /Formal container image does not match the validated image for tos-frontend/)
  const events = await readEventLog(fixture.eventLog)
  assert.equal(events.includes('up'), true)
  assert.equal(events.includes('success'), false)
})

test('non-graceful candidate failure leaves formal services untouched', async (testContext) => {
  const fixture = await runServerApplyFixture(testContext, {
    validateCandidatesBeforeSwitch: true,
    gracefulFailStage: 'candidate-ready',
    validatePersistence: null,
    createHostDataDirectories: false,
  })

  assert.notEqual(fixture.result.status, 0)
  const events = await readEventLog(fixture.eventLog)
  assert.equal(events.includes('up'), false)
  assert.equal(events.includes('candidate-backend:cleanup'), true)
  assert.equal(events.includes('candidate-frontend:cleanup'), true)
  assert.equal(events.includes('candidate-identity:cleanup'), true)
})

test('non-graceful candidate cleanup failure blocks the formal deployment', async (testContext) => {
  const fixture = await runServerApplyFixture(testContext, {
    validateCandidatesBeforeSwitch: true,
    candidateCleanupFailureService: 'frontend',
  })

  assert.notEqual(fixture.result.status, 0)
  const events = await readEventLog(fixture.eventLog)
  assert.equal(events.includes('up'), false)
  assert.equal(events.includes('candidate-frontend:cleanup'), true)
})

test('non-graceful candidate validation rejects nonstandard ports before build', async (testContext) => {
  const fixture = await runServerApplyFixture(testContext, {
    validateCandidatesBeforeSwitch: true,
    candidateBackendPort: '18000',
  })

  assert.notEqual(fixture.result.status, 0)
  const events = await readEventLog(fixture.eventLog)
  assert.equal(events.includes('build'), false)
  assert.equal(events.includes('up'), false)
})

test('candidate validation never deletes a pre-existing container with the predicted name', async (testContext) => {
  const existingName = 'tos-backend-candidate-fixture-deploy'
  const fixture = await runServerApplyFixture(testContext, {
    validateCandidatesBeforeSwitch: true,
    existingCandidateName: existingName,
  })

  assert.notEqual(fixture.result.status, 0)
  const commands = await readFile(fixture.commandLog, 'utf8')
  assert.doesNotMatch(commands, new RegExp(`docker rm -f ${existingName}`))
  const events = await readEventLog(fixture.eventLog)
  assert.equal(events.includes('build'), false)
  assert.equal(events.includes('up'), false)
})

test('preserved Run Observer is not recreated by a candidate-validated deployment', async (testContext) => {
  const fixture = await runServerApplyFixture(testContext, {
    validateCandidatesBeforeSwitch: true,
    preserveRunObserver: true,
  })

  assert.equal(fixture.result.status, 0, fixture.result.stderr)
  const events = await readEventLog(fixture.eventLog)
  assert.equal(events.includes('up-no-deps'), true)
  assert.ok(events.filter((event) => event === 'observer-check').length >= 3)
  const commands = await readFile(fixture.commandLog, 'utf8')
  assert.doesNotMatch(commands, /up -d[^\n]*\brun-observer\b/)
})

test('preserved Run Observer identity drift fails the deployment verification', async (testContext) => {
  const fixture = await runServerApplyFixture(testContext, {
    validateCandidatesBeforeSwitch: true,
    preserveRunObserver: true,
    changeRunObserverAfterUp: true,
  })

  assert.notEqual(fixture.result.status, 0)
  const events = await readEventLog(fixture.eventLog)
  assert.equal(events.includes('up-no-deps'), true)
  assert.equal(events.includes('success'), false)
})

test('graceful server apply candidate failure leaves the formal upstream active', async (testContext) => {
  const fixture = await runServerApplyFixture(testContext, {
    graceful: true,
    gracefulFailStage: 'candidate-ready',
    validatePersistence: null,
    createHostDataDirectories: false,
  })

  assert.notEqual(fixture.result.status, 0)
  const activeConfig = await readFile(fixture.activeUpstreamFile, 'utf8')
  assert.match(activeConfig, /127\.0\.0\.1:18000/)
  assert.match(activeConfig, /127\.0\.0\.1:18080/)
  const events = await readEventLog(fixture.eventLog)
  assert.equal(events.includes('formal-up'), false)
  assert.equal(events.includes('switch:18001,18081,18090'), false)
})

test('graceful deployment rejects a formal identity container using a different image', async (testContext) => {
  const fixture = await runServerApplyFixture(testContext, {
    graceful: true,
    formalImageDriftService: 'identity',
  })

  assert.notEqual(fixture.result.status, 0)
  assert.match(fixture.result.stderr, /Formal container image does not match the validated image for tos-identity/)
  const events = await readEventLog(fixture.eventLog)
  assert.equal(events.includes('formal-up'), true)
  assert.equal(events.includes('switch:18000,18080,18089'), false)
  assert.equal(events.includes('success'), false)
})

test('graceful server apply identity candidate failure leaves the formal triplet active', async (testContext) => {
  const fixture = await runServerApplyFixture(testContext, {
    graceful: true,
    gracefulFailStage: 'candidate-identity-ready',
    validatePersistence: null,
    createHostDataDirectories: false,
  })

  assert.notEqual(fixture.result.status, 0)
  const activeConfig = await readFile(fixture.activeUpstreamFile, 'utf8')
  assert.match(activeConfig, /127\.0\.0\.1:18000/)
  assert.match(activeConfig, /127\.0\.0\.1:18080/)
  assert.match(activeConfig, /127\.0\.0\.1:18089/)
  const events = await readEventLog(fixture.eventLog)
  assert.equal(events.includes('switch:18001,18081,18090'), false)
  assert.equal(events.includes('candidate-identity:cleanup'), true)
})

test('graceful server apply formal drain timeout keeps the candidate upstream active', async (testContext) => {
  const fixture = await runServerApplyFixture(testContext, {
    graceful: true,
    gracefulFailStage: 'formal-drain',
    validatePersistence: null,
    createHostDataDirectories: false,
  })

  assert.notEqual(fixture.result.status, 0)
  const activeConfig = await readFile(fixture.activeUpstreamFile, 'utf8')
  assert.match(activeConfig, /127\.0\.0\.1:18001/)
  assert.match(activeConfig, /127\.0\.0\.1:18081/)
  assert.match(activeConfig, /127\.0\.0\.1:18090/)
  const events = await readEventLog(fixture.eventLog)
  assert.equal(events.includes('formal-up'), false)
  assert.equal(events.includes('candidate-backend:cleanup'), false)
})

test('graceful server apply formal readiness failure keeps the healthy candidate active', async (testContext) => {
  const fixture = await runServerApplyFixture(testContext, {
    graceful: true,
    gracefulFailStage: 'formal-ready',
    validatePersistence: null,
    createHostDataDirectories: false,
  })

  assert.notEqual(fixture.result.status, 0)
  const activeConfig = await readFile(fixture.activeUpstreamFile, 'utf8')
  assert.match(activeConfig, /127\.0\.0\.1:18001/)
  assert.match(activeConfig, /127\.0\.0\.1:18081/)
  assert.match(activeConfig, /127\.0\.0\.1:18090/)
  const events = await readEventLog(fixture.eventLog)
  assert.equal(events.includes('formal-up'), true)
  assert.equal(events.includes('candidate-backend:cleanup'), false)
})

test('graceful server apply formal identity readiness failure keeps the healthy candidate triplet active', async (testContext) => {
  const fixture = await runServerApplyFixture(testContext, {
    graceful: true,
    gracefulFailStage: 'formal-identity-ready',
    validatePersistence: null,
    createHostDataDirectories: false,
  })

  assert.notEqual(fixture.result.status, 0)
  const activeConfig = await readFile(fixture.activeUpstreamFile, 'utf8')
  assert.match(activeConfig, /127\.0\.0\.1:18001/)
  assert.match(activeConfig, /127\.0\.0\.1:18081/)
  assert.match(activeConfig, /127\.0\.0\.1:18090/)
  const events = await readEventLog(fixture.eventLog)
  assert.equal(events.includes('formal-up'), true)
  assert.equal(events.includes('candidate-identity:cleanup'), false)
})

test('graceful deployment documentation covers identity candidate and schema 2 recovery', async () => {
  const [runbook, entrypoints, workflow] = await Promise.all([
    readFile(new URL('../../docs/server-deployment-runbook.md', import.meta.url), 'utf8'),
    readFile(new URL('../../docs/engineering-entrypoints.md', import.meta.url), 'utf8'),
    readFile(new URL('../../docs/tos-ai-workflow.md', import.meta.url), 'utf8'),
  ])

  assert.doesNotMatch(runbook, /无中断模式只覆盖\s*\n?`tos-backend` 和 `tos-frontend`/)
  assert.match(runbook, /identity[^\n]*`18089`[^\n]*`18090`/i)
  assert.match(runbook, /"schema"\s*:\s*2/)
  assert.match(runbook, /identity_container_id/)
  assert.match(runbook, /identity_image_id/)
  assert.match(runbook, /graceful_switch_upstreams 18000 18080 18089/)
  assert.match(entrypoints, /identity[^\n]*18090/i)
  assert.match(workflow, /backend\/frontend\/identity[^\n]*无中断/i)
})

test('Beijing integrated edge wires the shared-group contract into raw Cloudreve', async () => {
  const script = await readFile(
    new URL('../server/configure-beijing-integrated-http-edge.sh', import.meta.url),
    'utf8',
  )

  assert.match(
    script,
    /TOS_CLOUD_GROUP_API_URL=http:\/\/127\.0\.0\.1:18088\/api\/v1\/internal\/cloud-drive\/groups/,
  )
  assert.match(script, /environment_file = f"EnvironmentFile=-\{cloud_env_path\}"/)
  assert.match(script, /runtime_group_api=/)
  assert.match(script, /runtime_group_secret=/)
  assert.match(script, /Cloudreve shared-group secret does not match Identity/)
})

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

test('server apply rejects a changed frontend dist before any deployment mutation', {
  skip: resolveBehaviorBashCommand() ? false : 'No native Bash fixture runtime is available.',
}, async (testContext) => {
  const fixture = await runServerApplyFixture(testContext, { tamperFrontendDist: true })

  assert.notEqual(fixture.result.status, 0)
  assert.match(fixture.result.stderr, /frontend dist hash mismatch|manifest verification/)
  await assertPathDoesNotExist(join(fixture.deploymentRoot, 'backups'))
  await assertPathDoesNotExist(fixture.buildMarker)
  await assertPathDoesNotExist(fixture.upMarker)
  assert.equal(
    await readFile(join(fixture.deploymentRoot, 'tms-backend', 'api', 'original.txt'), 'utf8'),
    'original backend\n',
  )
})

test('server apply validates a simulated deployment-user-unreadable FastAPI environment through effective Compose config', {
  skip: resolveBehaviorBashCommand() ? false : 'No native Bash fixture runtime is available.',
}, async (testContext) => {
  const fastApiSecret = 'fixture-fastapi-secret-sentinel-value-0001'
  const fixture = await runServerApplyFixture(testContext, {
    enableFastApiIdentity: true,
    forbidDirectFastApiEnvRead: true,
    fastApiProxySecret: fastApiSecret,
  })

  const diagnosticLogs = [
    fixture.result.stderr,
    await readOptionalText(fixture.commandLog),
    await readOptionalText(fixture.eventLog),
    await readOptionalText(fixture.pythonArgvLog),
  ].join('\n')
  assert.equal(fixture.result.status, 0, diagnosticLogs)
  const pythonCalls = await readFile(fixture.pythonArgvLog, 'utf8')
  assert.doesNotMatch(pythonCalls, /tos-fastapi-identity\.env/)
  const sudoCalls = await readFile(fixture.commandLog, 'utf8')
  assert.match(
    sudoCalls,
    /docker-compose\.fastapi-identity\.yml[^\n]*config --format json/,
  )
  assert.doesNotMatch(sudoCalls, /^(?:cat|python3)(?:\s|$)/m)
  const events = await readEventLog(fixture.eventLog)
  assertEventsInOrder(events, ['fastapi-env-compose-read', 'build'])
  assert.doesNotMatch(
    [fixture.result.stdout, fixture.result.stderr, sudoCalls, events.join('\n'), pythonCalls].join('\n'),
    new RegExp(fastApiSecret),
  )
})

test('server apply rejects an invalid effective FastAPI identity environment before mutation', {
  skip: resolveBehaviorBashCommand() ? false : 'No native Bash fixture runtime is available.',
}, async (testContext) => {
  const fixture = await runServerApplyFixture(testContext, {
    enableFastApiIdentity: true,
    forbidDirectFastApiEnvRead: true,
    fastApiIdentityMode: 'local',
  })

  await assertFastApiPreflightFailureIsSafe(fixture, ['fixture-fastapi-proxy-secret-value-0001'])
})

test('server apply rejects a short effective FastAPI proxy secret before mutation', {
  skip: resolveBehaviorBashCommand() ? false : 'No native Bash fixture runtime is available.',
}, async (testContext) => {
  const shortSecret = 's'.repeat(31)
  const fixture = await runServerApplyFixture(testContext, {
    enableFastApiIdentity: true,
    forbidDirectFastApiEnvRead: true,
    fastApiProxySecret: shortSecret,
  })

  await assertFastApiPreflightFailureIsSafe(fixture, [shortSecret])
})

test('server apply rejects a missing effective FastAPI proxy secret before mutation', {
  skip: resolveBehaviorBashCommand() ? false : 'No native Bash fixture runtime is available.',
}, async (testContext) => {
  const fixture = await runServerApplyFixture(testContext, {
    enableFastApiIdentity: true,
    forbidDirectFastApiEnvRead: true,
    fastApiProxySecret: null,
  })

  await assertFastApiPreflightFailureIsSafe(fixture)
})

test('server apply suppresses Compose diagnostics when effective FastAPI config rendering fails', {
  skip: resolveBehaviorBashCommand() ? false : 'No native Bash fixture runtime is available.',
}, async (testContext) => {
  const composeError = 'fixture-compose-secret-error-sentinel'
  const fastApiSecret = 'fixture-fastapi-secret-sentinel-value-0002'
  const fixture = await runServerApplyFixture(testContext, {
    enableFastApiIdentity: true,
    forbidDirectFastApiEnvRead: true,
    fastApiComposeFailure: true,
    fastApiComposeError: composeError,
    fastApiProxySecret: fastApiSecret,
  })

  await assertFastApiPreflightFailureIsSafe(fixture, [composeError, fastApiSecret])
})

test('server apply rejects malformed effective FastAPI Compose JSON before mutation', {
  skip: resolveBehaviorBashCommand() ? false : 'No native Bash fixture runtime is available.',
}, async (testContext) => {
  const fixture = await runServerApplyFixture(testContext, {
    enableFastApiIdentity: true,
    forbidDirectFastApiEnvRead: true,
    fastApiComposeMalformed: true,
  })

  await assertFastApiPreflightFailureIsSafe(fixture)
})

test('server apply rejects a FastAPI private environment not owned by root before Compose rendering', {
  skip: resolveBehaviorBashCommand() ? false : 'No native Bash fixture runtime is available.',
}, async (testContext) => {
  const fastApiSecret = 'fixture-fastapi-secret-sentinel-value-0003'
  const fixture = await runServerApplyFixture(testContext, {
    enableFastApiIdentity: true,
    forbidDirectFastApiEnvRead: true,
    fastApiEnvMetadata: '1000:1000:600',
    fastApiProxySecret: fastApiSecret,
  })

  assert.notEqual(fixture.result.status, 0)
  assert.match(fixture.result.stderr, /owned by root:root with mode 600/)
  assert.doesNotMatch(
    [
      fixture.result.stdout,
      fixture.result.stderr,
      await readOptionalText(fixture.commandLog),
      await readOptionalText(fixture.eventLog),
      await readOptionalText(fixture.pythonArgvLog),
    ].join('\n'),
    new RegExp(fastApiSecret),
  )
  await assertPathDoesNotExist(join(fixture.deploymentRoot, 'backups'))
  await assertPathDoesNotExist(fixture.buildMarker)
  await assertPathDoesNotExist(fixture.upMarker)
})

test('default server apply skips persistence validation when host data directories are absent', {
  skip: resolveBehaviorBashCommand() ? false : 'No native Bash fixture runtime is available.',
}, async (testContext) => {
  const fixture = await runServerApplyFixture(testContext, {
    validatePersistence: null,
    createHostDataDirectories: false,
  })

  assert.equal(fixture.result.status, 0, fixture.result.stderr)
  await assertPathDoesNotExist(join(fixture.deploymentRoot, 'data', 'backend'))
  await assertPathDoesNotExist(join(fixture.deploymentRoot, 'data', 'uploads'))
  await stat(fixture.buildMarker)
  await stat(fixture.upMarker)
  await stat(fixture.healthMarker)

  const validatorCalls = (await readFile(fixture.pythonArgvLog, 'utf8'))
    .split(/\r?\n/)
    .filter((line) => line.includes('validate-backend-persistence.py'))
  assert.deepEqual(validatorCalls, [])

  const events = await readEventLog(fixture.eventLog)
  for (const persistenceEvent of [
    'compose-preflight',
    'preflight-validator',
    'config-image',
    'image-inspect',
    'container-id',
    'container-inspect',
    'runtime-validator',
  ]) {
    assert.equal(events.includes(persistenceEvent), false)
  }
  assert.equal(events.includes('success'), true)
})

test('public server apply validates all three mounts before and after deployment', {
  skip: resolveBehaviorBashCommand() ? false : 'No native Bash fixture runtime is available.',
}, async (testContext) => {
  const fixture = await runServerApplyFixture(testContext)

  assert.equal(
    fixture.result.status,
    0,
    `${fixture.result.stderr}\n${await readFile(fixture.commandLog, 'utf8')}`,
  )
  await stat(join(fixture.deploymentRoot, 'data', 'backend'))
  await stat(join(fixture.deploymentRoot, 'data', 'uploads'))
  await stat(fixture.buildMarker)
  await stat(fixture.upMarker)
  await stat(fixture.healthMarker)
  const validatorCalls = (await readFile(fixture.pythonArgvLog, 'utf8'))
    .split(/\r?\n/)
    .filter((line) => line.includes('validate-backend-persistence.py'))
  assert.equal(validatorCalls.length, 3)
  assert.match(validatorCalls[0], /\t--input-kind\tprepare/)
  assert.match(validatorCalls[0], /\t--approved-host-root\t/)
  assert.match(validatorCalls[0], /\t--expected-shared-uploads-host-dir\t/)
  assert.match(validatorCalls[1], /\t--input-kind\tcompose/)
  assert.match(validatorCalls[1], /\t--expected-shared-uploads-host-dir\t/)
  assert.match(validatorCalls[2], /\t--input-kind\tinspect/)
  assert.match(validatorCalls[2], new RegExp(`\\t--expected-image-id\\t${newBuildImageId}`))
  assert.match(validatorCalls[2], /\t--expected-shared-uploads-host-dir\t/)
  assert.deepEqual(await readEventLog(fixture.eventLog), [
    'compose-preflight',
    'preflight-validator',
    'build',
    'config-image',
    'image-inspect',
    'up',
    'container-id',
    'container-inspect',
    'runtime-validator',
    'identity-build',
    'up',
    'up',
    'health',
    'health',
    'health',
    'health',
    'health',
    'health',
    'health',
    'health',
    'success',
  ])
})

test('persistence preflight pipeline completes before build when the producer starts slowly', {
  skip: resolveBehaviorBashCommand() ? false : 'No native Bash fixture runtime is available.',
}, async (testContext) => {
  const fixture = await runServerApplyFixture(testContext, { composePreflightDelay: '0.2' })

  assert.equal(fixture.result.status, 0, fixture.result.stderr)
  assert.deepEqual((await readEventLog(fixture.eventLog)).slice(0, 3), [
    'compose-preflight',
    'preflight-validator',
    'build',
  ])
})

test('common apply never creates a missing host-data leaf through an external symlink', async (testContext) => {
  const linuxRuntime = resolveLinuxBehaviorRuntime()
  if (!linuxRuntime) {
    testContext.skip('No Linux runtime is available for nofollow directory behavior.')
    return
  }

  const fixtureRoot = await mkdtemp(join(tmpdir(), 'tos-apply-nofollow-'))
  testContext.after(() => rm(fixtureRoot, { recursive: true, force: true }))
  const deploymentRoot = join(fixtureRoot, 'deployment')
  const packageRoot = join(fixtureRoot, 'package')
  const outsideRoot = join(fixtureRoot, 'outside')
  const stubBin = join(fixtureRoot, 'bin')
  const stdoutPath = join(fixtureRoot, 'stdout.log')
  const stderrPath = join(fixtureRoot, 'stderr.log')
  await createApplyPackageSkeleton(packageRoot)
  await createDeploymentSkeleton(deploymentRoot)
  await mkdir(outsideRoot, { recursive: true })
  await writeText(join(stubBin, 'sudo'), '#!/bin/sh\nexit 1\n')
  await chmod(join(stubBin, 'sudo'), 0o755)

  const linuxPaths = [deploymentRoot, packageRoot, outsideRoot, stdoutPath, stderrPath, stubBin]
    .map((path) => toLinuxBehaviorPath(linuxRuntime, path))
  const behaviorScript = String.raw`
set -eu
deployment_root="$1"
package_root="$2"
outside_root="$3"
stdout_path="$4"
stderr_path="$5"
stub_bin="$6"
ln -s -- "$outside_root" "$deployment_root/external"
set +e
PATH="$stub_bin:$PATH" \
TOS_ROOT="$deployment_root" \
TOS_BACKEND_APPROVED_HOST_ROOT="$deployment_root" \
TOS_BACKEND_HOST_DATA_DIR="$deployment_root/external/missing-leaf" \
TOS_BACKEND_CONTAINER_DATA_DIR="/app/backend-data" \
TOS_BACKEND_VALIDATE_SHARED_UPLOADS=0 \
bash "$package_root/deploy/apply-server-update.sh" >"$stdout_path" 2>"$stderr_path"
apply_status=$?
set -e
test "$apply_status" -ne 0
test ! -e "$outside_root/missing-leaf"
`
  const result = spawnSync(
    linuxRuntime.command,
    buildLinuxBehaviorBashArguments(linuxRuntime, behaviorScript, linuxPaths),
    { encoding: 'utf8' },
  )

  assert.equal(
    result.status,
    0,
    `${result.stderr}\n${await readFile(stdoutPath, 'utf8')}\n${await readFile(stderrPath, 'utf8')}`,
  )
  await assertPathDoesNotExist(join(outsideRoot, 'missing-leaf'))
})

test('build image lookup rejects empty, multiline, whitespace, and invalid outputs before up', {
  skip: resolveBehaviorBashCommand() ? false : 'No native Bash fixture runtime is available.',
}, async (testContext) => {
  const scenarios = [
    {
      name: 'empty-image-reference',
      options: { buildImageReferenceOutput: '' },
      expectedEvents: ['compose-preflight', 'preflight-validator', 'build', 'config-image'],
    },
    {
      name: 'multiline-image-reference',
      options: { buildImageReferenceOutput: 'first.invalid/tos:one\nsecond.invalid/tos:two\n' },
      expectedEvents: ['compose-preflight', 'preflight-validator', 'build', 'config-image'],
    },
    {
      name: 'whitespace-image-reference',
      options: { buildImageReferenceOutput: '   \n' },
      expectedEvents: ['compose-preflight', 'preflight-validator', 'build', 'config-image'],
    },
    {
      name: 'invalid-image-reference',
      options: { buildImageReferenceOutput: 'invalid@@reference\n' },
      expectedEvents: [
        'compose-preflight',
        'preflight-validator',
        'build',
        'config-image',
        'unexpected-image-inspect',
      ],
    },
    {
      name: 'empty-image-id',
      options: { buildImageIdOutput: '' },
      expectedEvents: ['compose-preflight', 'preflight-validator', 'build', 'config-image', 'image-inspect'],
    },
    {
      name: 'multiline-image-id',
      options: { buildImageIdOutput: `${newBuildImageId}\n${oldContainerImageId}\n` },
      expectedEvents: ['compose-preflight', 'preflight-validator', 'build', 'config-image', 'image-inspect'],
    },
    {
      name: 'invalid-image-id',
      options: { buildImageIdOutput: 'sha256:not-a-docker-image-id\n' },
      expectedEvents: ['compose-preflight', 'preflight-validator', 'build', 'config-image', 'image-inspect'],
    },
    {
      name: 'whitespace-image-id',
      options: { buildImageIdOutput: `${newBuildImageId} extra\n` },
      expectedEvents: ['compose-preflight', 'preflight-validator', 'build', 'config-image', 'image-inspect'],
    },
  ]

  for (const scenario of scenarios) {
    await testContext.test(scenario.name, async (subtest) => {
      const fixture = await runServerApplyFixture(subtest, scenario.options)

      assert.notEqual(fixture.result.status, 0)
      assert.equal(
        fixture.result.stderr.replace(/\r\n/g, '\n'),
        'Backend data persistence verification failed.\n',
      )
      assert.deepEqual(await readEventLog(fixture.eventLog), scenario.expectedEvents)
      await stat(fixture.buildMarker)
      await assertPathDoesNotExist(fixture.upMarker)
      await assertPathDoesNotExist(fixture.healthMarker)
      assert.doesNotMatch(fixture.result.stdout, /Applied TOS server update/)
    })
  }
})

test('missing either public uploads mount fails preflight before every deployment mutation', {
  skip: resolveBehaviorBashCommand() ? false : 'No native Bash fixture runtime is available.',
}, async (testContext) => {
  for (const composeVariant of ['missing-data-uploads', 'missing-app-uploads']) {
    await testContext.test(composeVariant, async (subtest) => {
      const fixture = await runServerApplyFixture(subtest, { composeVariant })

      assert.notEqual(fixture.result.status, 0)
      assert.equal(fixture.result.stdout, '')
      assert.equal(
        fixture.result.stderr.replace(/\r\n/g, '\n'),
        'Backend data persistence preflight failed.\n',
      )
      assert.doesNotMatch(fixture.result.stderr, /private-sensitive|compose\.json|deployment/)
      await assertPathDoesNotExist(join(fixture.deploymentRoot, 'backups'))
      assert.equal(
        await readFile(join(fixture.deploymentRoot, 'tms-backend', 'api', 'original.txt'), 'utf8'),
        'original backend\n',
      )
      await assertPathDoesNotExist(fixture.buildMarker)
      await assertPathDoesNotExist(fixture.upMarker)
    })
  }
})

test('duplicate, non-bind, and wrong-realpath public mounts have no deployment side effects', {
  skip: resolveBehaviorBashCommand() ? false : 'No native Bash fixture runtime is available.',
}, async (testContext) => {
  for (const composeVariant of [
    'duplicate-app-uploads',
    'non-bind-app-uploads',
    'wrong-realpath-app-uploads',
  ]) {
    await testContext.test(composeVariant, async (subtest) => {
      const fixture = await runServerApplyFixture(subtest, { composeVariant })

      assert.notEqual(fixture.result.status, 0)
      assert.equal(fixture.result.stdout, '')
      assert.equal(
        fixture.result.stderr.replace(/\r\n/g, '\n'),
        'Backend data persistence preflight failed.\n',
      )
      assert.doesNotMatch(fixture.result.stderr, /private-sensitive/)
      await assertPathDoesNotExist(join(fixture.deploymentRoot, 'backups'))
      assert.equal(
        await readFile(join(fixture.deploymentRoot, 'tms-backend', 'api', 'original.txt'), 'utf8'),
        'original backend\n',
      )
      await assertPathDoesNotExist(fixture.buildMarker)
      await assertPathDoesNotExist(fixture.upMarker)
    })
  }
})

test('invalid shared uploads validation switch fails before invoking the validator or deployment', {
  skip: resolveBehaviorBashCommand() ? false : 'No native Bash fixture runtime is available.',
}, async (testContext) => {
  const fixture = await runServerApplyFixture(testContext, { validateSharedUploads: 'invalid' })

  assert.notEqual(fixture.result.status, 0)
  assert.equal(fixture.result.stdout, '')
  assert.equal(
    fixture.result.stderr.replace(/\r\n/g, '\n'),
    'Backend data persistence preflight failed.\n',
  )
  await assertPathDoesNotExist(fixture.pythonArgvLog)
  await assertPathDoesNotExist(join(fixture.deploymentRoot, 'backups'))
  assert.equal(
    await readFile(join(fixture.deploymentRoot, 'tms-backend', 'api', 'original.txt'), 'utf8'),
    'original backend\n',
  )
  await assertPathDoesNotExist(fixture.buildMarker)
  await assertPathDoesNotExist(fixture.upMarker)
})

test('runtime image or uploads mount mismatch stops after up and before health verification', {
  skip: resolveBehaviorBashCommand() ? false : 'No native Bash fixture runtime is available.',
}, async (testContext) => {
  for (const scenario of [
    { name: 'wrong-image', inspectImageId: oldContainerImageId },
    { name: 'missing-app-uploads', inspectVariant: 'missing-app-uploads' },
  ]) {
    await testContext.test(scenario.name, async (subtest) => {
      const fixture = await runServerApplyFixture(subtest, scenario)

      assert.notEqual(fixture.result.status, 0)
      assert.equal(
        fixture.result.stderr.replace(/\r\n/g, '\n'),
        'Backend data persistence verification failed.\n',
      )
      assert.doesNotMatch(fixture.result.stderr, /private-sensitive/)
      await stat(fixture.buildMarker)
      await stat(fixture.upMarker)
      await assertPathDoesNotExist(fixture.healthMarker)
      assert.doesNotMatch(fixture.result.stdout, /Applied TOS server update/)
      assert.deepEqual(await readEventLog(fixture.eventLog), [
        'compose-preflight',
        'preflight-validator',
        'build',
        'config-image',
        'image-inspect',
        'up',
        'container-id',
        'container-inspect',
        'runtime-validator',
        'restart-disabled',
        'container-stop',
        'stopped-check',
      ])
      const dockerCommands = await readFile(fixture.commandLog, 'utf8')
      assert.match(dockerCommands, new RegExp(`docker inspect ${backendContainerId}`))
      assert.match(
        dockerCommands,
        new RegExp(`docker update --restart=no ${backendContainerId}`),
      )
      assert.match(dockerCommands, new RegExp(`docker stop ${backendContainerId}`))
    })
  }
})

test('runtime verification cleanup remains fail closed and sanitized when cleanup has errors', {
  skip: resolveBehaviorBashCommand() ? false : 'No native Bash fixture runtime is available.',
}, async (testContext) => {
  for (const cleanupFailureStep of ['restart-disabled', 'container-stop', 'stopped-check']) {
    await testContext.test(cleanupFailureStep, async (subtest) => {
      const fixture = await runServerApplyFixture(subtest, {
        inspectImageId: oldContainerImageId,
        cleanupFailureStep,
      })

      assert.notEqual(fixture.result.status, 0)
      assert.equal(
        fixture.result.stderr.replace(/\r\n/g, '\n'),
        'Backend data persistence verification failed.\n',
      )
      assert.doesNotMatch(fixture.result.stderr, /private-sensitive|deployment|compose\.json/)
      await assertPathDoesNotExist(fixture.healthMarker)
      const events = await readEventLog(fixture.eventLog)
      assert(events.includes('restart-disabled'))
      assert(events.includes('container-stop'))
      assert(events.includes('stopped-check'))
      assert.doesNotMatch(fixture.result.stdout, /Applied TOS server update/)
    })
  }

  await testContext.test('reported-running-after-stop', async (subtest) => {
    const fixture = await runServerApplyFixture(subtest, {
      inspectImageId: oldContainerImageId,
      stoppedStateOutput: 'true\n',
    })

    assert.notEqual(fixture.result.status, 0)
    assert.equal(
      fixture.result.stderr.replace(/\r\n/g, '\n'),
      'Backend data persistence verification failed.\n',
    )
    assert.deepEqual((await readEventLog(fixture.eventLog)).slice(-3), [
      'restart-disabled',
      'container-stop',
      'stopped-check',
    ])
    await assertPathDoesNotExist(fixture.healthMarker)
  })
})

test('single-mount mode omits the shared uploads validator argument and still verifies the image', {
  skip: resolveBehaviorBashCommand() ? false : 'No native Bash fixture runtime is available.',
}, async (testContext) => {
  const fixture = await runServerApplyFixture(testContext, { sharedUploads: false })

  assert.equal(fixture.result.status, 0, fixture.result.stderr)
  const validatorCalls = (await readFile(fixture.pythonArgvLog, 'utf8'))
    .split(/\r?\n/)
    .filter((line) => line.includes('validate-backend-persistence.py'))
  assert.equal(validatorCalls.length, 3)
  assert.match(validatorCalls[0], /\t--input-kind\tprepare/)
  for (const call of validatorCalls) {
    assert.match(call, /\t--approved-host-root\t/)
    assert.match(call, /\t--expected-container-dir\t\/app\/backend-data/)
    assert.doesNotMatch(call, /--expected-shared-uploads-host-dir/)
  }
  assert.match(validatorCalls[2], new RegExp(`\\t--expected-image-id\\t${newBuildImageId}`))
})

test('server apply script removes deploy-owned top-level files after backup and before copy', async () => {
  const deployScript = (await readFile(
    new URL('../server/apply-server-update.sh', import.meta.url),
    'utf8',
  )).replace(/\r\n?/g, '\n')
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

test('server apply script reuses one verified frontend dist without rebuilding it', async () => {
  const deployScript = await readFile(new URL('../server/apply-server-update.sh', import.meta.url), 'utf8')

  assert.match(deployScript, /BUILD_ARGS=\(\)/)
  assert.match(deployScript, /if \[ "\$\{TOS_DOCKER_NO_CACHE:-0\}" = "1" \]; then/)
  assert.match(deployScript, /BUILD_ARGS\+=\(--no-cache\)/)
  assert.match(deployScript, /docker_compose build "\$\{BUILD_ARGS\[@\]\}" tos-backend/)
  assert.doesNotMatch(deployScript, /docker_compose build[^\n]*tos-frontend/)
  assert.match(deployScript, /docker_compose up -d --no-build tos-frontend/)
  assert.match(deployScript, /validate_prebuilt_frontend_dist/)
  assert.match(deployScript, /sha256sum -c '\$checksum_container_path'/)
  assert.match(deployScript, /find "\$webroot" -mindepth 1 -maxdepth 1 -exec rm -rf -- \{\} \+/)
})

test('server apply script requires and starts the Java identity service', async () => {
  const deployScript = await readFile(new URL('../server/apply-server-update.sh', import.meta.url), 'utf8')

  assert.match(deployScript, /Missing identity service source in package/)
  assert.match(deployScript, /cp -a "\$SRC\/tms-identity-service\/src" tms-identity-service\//)
  assert.match(deployScript, /cp -a "\$SRC\/tms-identity-service\/\.dockerignore" tms-identity-service\//)
  assert.match(deployScript, /TOS_IDENTITY_COMPOSE_FILE:-/)
  assert.match(deployScript, /TOS_IDENTITY_COMPOSE_FILE must be relative to the deployment root/)
  assert.match(deployScript, /Identity Compose overlay does not exist/)
  assert.match(deployScript, /if ! docker_compose config --format json/)
  assert.doesNotMatch(
    deployScript,
    /if ! sudo docker compose -f docker-compose\.tos\.yml config --format json/,
  )
  assert.match(deployScript, /ACTIVE_COMPOSE_ARGS\+=\(-f "\$IDENTITY_COMPOSE_FILE"\)/)
  assert.match(deployScript, /TOS_BACKEND_PERSISTENCE_COMPOSE_FILE:-/)
  assert.match(deployScript, /TOS_BACKEND_PERSISTENCE_COMPOSE_FILE must be relative to the deployment root/)
  assert.match(deployScript, /Backend persistence Compose overlay does not exist/)
  assert.match(deployScript, /ACTIVE_COMPOSE_ARGS\+=\(-f "\$BACKEND_PERSISTENCE_COMPOSE_FILE"\)/)
  assert.match(deployScript, /TOS_ENABLE_IDENTITY_MINIO_SHARED:-0/)
  assert.match(deployScript, /Missing identity MinIO shared-network Compose overlay/)
  assert.match(
    deployScript,
    /ACTIVE_COMPOSE_ARGS\+=\(-f "\$SRC\/deploy\/tos-identity\/docker-compose\.identity-minio-shared\.yml"\)/,
  )
  assert.match(deployScript, /grep -Fxq tos-identity <<<"\$BASE_COMPOSE_SERVICES"/)
  assert.match(deployScript, /effective Compose configuration must define the tos-identity service/)
  assert.match(deployScript, /docker_compose_build_identity "\$\{BUILD_ARGS\[@\]\}"/)
  assert.match(deployScript, /up -d tos-identity/)
  assert.match(deployScript, /TOS_IDENTITY_LOCAL_READINESS_URL:-http:\/\/127\.0\.0\.1:18088\/actuator\/health\/readiness/)
  assert.match(deployScript, /validate_local_identity_readiness_url/)
  assert.match(deployScript, /parsed\.hostname != "127\.0\.0\.1"/)
  assert.match(deployScript, /"\$IDENTITY_LOCAL_READINESS_URL"/)
  assert.match(deployScript, /wait_for_command "identity readiness" verify_local_identity_readiness/)
  assert.match(deployScript, /payload\.get\("status"\) != "UP"/)
  assert.doesNotMatch(deployScript, /IDENTITY_ENABLED/)
  assert.doesNotMatch(deployScript, /identity service was staged but not started/)
})

test('server apply script uses an explicit fail-closed Run Observer overlay gate', async () => {
  const deployScript = await readFile(new URL('../server/apply-server-update.sh', import.meta.url), 'utf8')
  const gracefulLibrary = await readFile(new URL('../server/graceful-deploy-lib.sh', import.meta.url), 'utf8')

  assert.match(deployScript, /Missing Run Observer source in package/)
  assert.match(deployScript, /Missing Run Observer compose overlay in package/)
  assert.match(deployScript, /Missing Run Observer environment contract in package/)
  assert.match(deployScript, /TOS_RUN_OBSERVER_ENABLED:-0/)
  assert.match(deployScript, /TOS_RUN_OBSERVER_ENABLED must be exactly 0 or 1/)
  assert.match(deployScript, /TOS_PRESERVE_RUN_OBSERVER:-0/)
  assert.match(deployScript, /TOS_PRESERVE_RUN_OBSERVER must be exactly 0 or 1/)
  assert.match(deployScript, /TOS_PRESERVE_RUN_OBSERVER=1 requires TOS_RUN_OBSERVER_ENABLED=1/)
  assert.match(deployScript, /TOS_VALIDATE_CANDIDATES_BEFORE_SWITCH:-0/)
  assert.match(deployScript, /TOS_VALIDATE_CANDIDATES_BEFORE_SWITCH must be exactly 0 or 1/)
  assert.match(deployScript, /validate_server_update_candidates/)
  assert.match(deployScript, /graceful_validate_candidate_configuration/)
  assert.match(deployScript, /cleanup_validation_candidates_strict/)
  assert.match(gracefulLibrary, /--lifespan off/)
  assert.match(gracefulLibrary, /SPRING_FLYWAY_ENABLED=false/)
  assert.match(gracefulLibrary, /TOS_IDENTITY_CANDIDATE_SAFE_MODE=true/)
  assert.match(deployScript, /up -d --no-deps tos-backend tos-frontend/)
  assert.match(deployScript, /verify_preserved_run_observer_identity/)
  assert.match(deployScript, /TOS_RUN_OBSERVER_ENV_FILE is not set/)
  assert.match(deployScript, /Run Observer environment file does not exist/)
  assert.match(deployScript, /RUN_OBSERVER_ROOT_ENV_ARGS=\(\)/)
  assert.match(deployScript, /RUN_OBSERVER_ROOT_ENV_ARGS=\(--env-file "\$ROOT\/\.env"\)/)
  assert.match(deployScript, /"\$\{RUN_OBSERVER_ROOT_ENV_ARGS\[@\]\}"/)
  assert.match(deployScript, /--env-file "\$RUN_OBSERVER_ENV_FILE"/)
  assert.match(deployScript, /run-observer-source-agent\.env/)
  assert.match(deployScript, /secrets\.token_urlsafe\(48\)/)
  assert.match(deployScript, /Generated and persisted the private Source Agent signing root/)
  assert.match(deployScript, /refusing silent rotation/)
  assert.match(deployScript, /RUN_OBSERVER_SOURCE_AGENT_ENV_ARGS=\(--env-file/)
  assert.match(deployScript, /--profile run-observer/)
  assert.match(deployScript, /"\$\{ACTIVE_COMPOSE_ARGS\[@\]\}"/)
  assert.match(deployScript, /-f docker-compose\.tos\.yml/)
  assert.match(deployScript, /-f "\$SRC\/deploy\/run-observer\.compose\.yml"/)
  assert.match(deployScript, /Run Observer overlay or private environment is invalid/)
  assert.match(deployScript, /RUN_OBSERVER_SERVICE=""/)
  assert.match(deployScript, /RUN_OBSERVER_SERVICE="run-observer"/)
  assert.match(deployScript, /Preserving the active Run Observer service and source/)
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
  const firstCopyOrBackupIndex = deployScript.search(/\r?\nprepare_application_backup_root\r?\n/)

  assert.match(deployScript, /TOS_PORTAL_PUBLIC_URL/)
  assert.match(deployScript, /TOS_IDENTITY_PUBLIC_BASE_URL/)
  assert.match(deployScript, /TOS_CLOUDREVE_PUBLIC_BASE_URL/)
  assert.match(deployScript, /GRACEFUL_DEPLOY_ENABLED="\$\{TOS_GRACEFUL_DEPLOY_ENABLED:-0\}"/)
  assert.match(deployScript, /TOS_GRACEFUL_DEPLOY_ENABLED must be exactly 0 or 1/)
  assert.match(deployScript, /TOS_PUBLIC_PROBE_ORIGIN:-/)
  assert.match(deployScript, /ipaddress\.ip_address\(parsed_probe\.hostname\)/)
  assert.match(deployScript, /TOS_PUBLIC_PROBE_ORIGIN must use a private or loopback IP address/)
  assert.match(deployScript, /PORTAL_PROBE_URL="\$\{PUBLIC_PROBE_URLS\[0\]\}"/)
  assert.match(deployScript, /required_scheme = "http" if allow_insecure_http else "https"/)
  assert.match(deployScript, /must not contain credentials/)
  assert.match(deployScript, /must not contain a query string or fragment/)
  assert.match(deployScript, /TOS_ALLOW_SAME_ORIGIN_CLOUDREVE=1/)
  assert.match(deployScript, /same-origin Cloudreve mode requires all three URLs to use one origin/)
  assert(composeGateIndex > -1)
  assert(observerGateIndex > -1)
  assert(publicUrlGateIndex > -1)
  assert(firstCopyOrBackupIndex > -1)
  assert(composeGateIndex < firstCopyOrBackupIndex)
  assert(observerGateIndex < firstCopyOrBackupIndex)
  assert(publicUrlGateIndex < firstCopyOrBackupIndex)
})

test('server apply script creates only a deployment-owned real backup root before application backups', async () => {
  const deployScript = await readFile(new URL('../server/apply-server-update.sh', import.meta.url), 'utf8')
  const prepareIndex = deployScript.search(/\nprepare_application_backup_root\r?\n/)
  const firstBackupIndex = deployScript.indexOf('cp -a tms-backend "backups/tms-backend.$DEPLOY_ID"')

  assert.match(deployScript, /if \[ ! -e "\$backup_root" \] && \[ ! -L "\$backup_root" \]; then/)
  assert.match(deployScript, /mkdir -m 700 -- "\$backup_root"/)
  assert.match(deployScript, /\[ ! -d "\$backup_root" \] \|\| \[ -L "\$backup_root" \]/)
  assert.match(deployScript, /stat -c '%u:%g:%a' "\$backup_root"/)
  assert.match(deployScript, /stat -c '%u:%g' "\$ROOT"/)
  assert.match(deployScript, /\[ ! -w "\$backup_root" \]/)
  assert(prepareIndex > -1 && firstBackupIndex > -1 && prepareIndex < firstBackupIndex)
  assert.doesNotMatch(deployScript, /chown[^\n]*backups/)
})

test('server apply script rejects redirects and Authelia before reporting public deployment success', async () => {
  const deployScript = await readFile(new URL('../server/apply-server-update.sh', import.meta.url), 'utf8')

  assert.match(deployScript, /PUBLIC_CURL_PROTOCOL="=https"/)
  assert.match(deployScript, /transport_args=\(--proto "\$PUBLIC_CURL_PROTOCOL"\)/)
  assert.match(deployScript, /--max-redirs 0/)
  assert.match(deployScript, /if \[ "\$status" != "200" \]; then/)
  assert.match(deployScript, /grep -Eiq 'authelia'/)
  assert.match(deployScript, /wait_for_command "public TOS portal"/)
  assert.match(deployScript, /public portal did not return the TOS application shell/)
  assert.match(deployScript, /\/api\/v1\/auth\/capabilities/)
  assert.match(deployScript, /"registrationEnabled", "passwordResetEnabled"/)
  assert.match(deployScript, /wait_for_command "public identity login write route"/)
  assert.match(deployScript, /identity login POST did not reach Java CSRF protection/)
  assert.match(deployScript, /CSRF_TOKEN_INVALID/)
  assert.match(deployScript, /405 Not Allowed/)
  assert.match(deployScript, /wait_for_command "public Cloudreve ping"/)
  assert.match(deployScript, /\/api\/v4\/site\/ping/)
  assert.match(deployScript, /Cloudreve ping response does not match the Cloudreve v4 contract/)

  const identityStartIndex = deployScript.indexOf('up -d tos-identity')
  const finalProbeStartIndex = deployScript.indexOf('wait_for_command "backend API"')
  const readinessIndex = deployScript.indexOf('wait_for_command "identity readiness"', finalProbeStartIndex)
  const portalProbeIndex = deployScript.indexOf('wait_for_command "public TOS portal"', finalProbeStartIndex)
  const backendProbeIndex = deployScript.indexOf('wait_for_command "public backend installer versions"', finalProbeStartIndex)
  const capabilitiesProbeIndex = deployScript.indexOf('wait_for_command "public identity capabilities"', finalProbeStartIndex)
  const loginWriteProbeIndex = deployScript.indexOf('wait_for_command "public identity login write route"', finalProbeStartIndex)
  const cloudreveProbeIndex = deployScript.indexOf('wait_for_command "public Cloudreve ping"', finalProbeStartIndex)
  const successIndex = deployScript.indexOf('echo "Applied TOS server update')

  assert(identityStartIndex < readinessIndex)
  assert(readinessIndex < portalProbeIndex)
  assert(portalProbeIndex < backendProbeIndex)
  assert(backendProbeIndex < capabilitiesProbeIndex)
  assert(capabilitiesProbeIndex < loginWriteProbeIndex)
  assert(loginWriteProbeIndex < cloudreveProbeIndex)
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
  assert.match(deployScript, /run_server_package_tests\(\) \{/)
  assert.match(deployScript, /\[\[ "\$variable_name" == TOS_\* \]\]/)
  assert.match(deployScript, /unset_args\+=\(-u "\$variable_name"\)/)
  assert.match(deployScript, /env "\$\{unset_args\[@\]\}" npm run test:server-package/)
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
  assert.match(deployScript, /GRACEFUL_DEPLOY_ENABLED="\$\{TOS_GRACEFUL_DEPLOY_ENABLED:-0\}"/)
  assert.match(deployScript, /TOS_GRACEFUL_DEPLOY_ENABLED must be exactly 0 or 1/)
  assert.match(deployScript, /TOS_GRACEFUL_DEPLOY_ENABLED="\$GRACEFUL_DEPLOY_ENABLED"/)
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
        environment: {
          TMS_BACKEND_DATA_DIR: '/app/backend-data',
          TOS_EXCEL_UPLOAD_BACKUP_ENABLED: 'true',
        },
        volumes: [],
      },
    },
  })
  assert.notEqual(missingMount.status, 0)
  assert.match(missingMount.stderr, /Agent data persistence preflight failed/)

  const namedVolume = runAgentPersistenceValidator(validator, {
    services: {
      'tos-backend': {
        environment: {
          TMS_BACKEND_DATA_DIR: '/app/backend-data',
          TOS_EXCEL_UPLOAD_BACKUP_ENABLED: 'true',
        },
        volumes: [{ type: 'volume', source: 'agent-data', target: '/app/backend-data' }],
      },
    },
  })
  assert.notEqual(namedVolume.status, 0)
  assert.match(namedVolume.stderr, /Agent data persistence preflight failed/)

  const wrongSource = runAgentPersistenceValidator(validator, {
    services: {
      'tos-backend': {
        environment: {
          TMS_BACKEND_DATA_DIR: '/app/backend-data',
          TOS_EXCEL_UPLOAD_BACKUP_ENABLED: 'true',
        },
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
          environment: {
            TMS_BACKEND_DATA_DIR: '/app/backend-data',
            TOS_EXCEL_UPLOAD_BACKUP_ENABLED: 'true',
          },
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
        environment: {
          TMS_BACKEND_DATA_DIR: '/app/backend-data',
          TOS_EXCEL_UPLOAD_BACKUP_ENABLED: 'true',
        },
        volumes: [{ type: 'bind', source: '/srv/tos/backend-data', target: '/app/backend-data' }],
      },
    },
  })
  assert.equal(valid.status, 0, valid.stderr)

  const missingUploadBackupFlag = runAgentPersistenceValidator(validator, {
    services: {
      'tos-backend': {
        environment: { TMS_BACKEND_DATA_DIR: '/app/backend-data' },
        volumes: [{ type: 'bind', source: '/srv/tos/backend-data', target: '/app/backend-data' }],
      },
    },
  })
  assert.notEqual(missingUploadBackupFlag.status, 0)
  assert.match(missingUploadBackupFlag.stderr, /Process upload backup preflight failed/)

  const incompleteMirror = runAgentPersistenceValidator(validator, {
    services: {
      'tos-backend': {
        environment: {
          TMS_BACKEND_DATA_DIR: '/app/backend-data',
          TOS_EXCEL_UPLOAD_BACKUP_ENABLED: 'true',
          TOS_PROCESS_ARTIFACT_MIRROR_ENABLED: 'true',
        },
        volumes: [{ type: 'bind', source: '/srv/tos/backend-data', target: '/app/backend-data' }],
      },
    },
  })
  assert.notEqual(incompleteMirror.status, 0)
  assert.match(incompleteMirror.stderr, /Process artifact mirror preflight failed/)

  const missingMirrorWriterId = runAgentPersistenceValidator(validator, {
    services: {
      'tos-backend': {
        environment: {
          TMS_BACKEND_DATA_DIR: '/app/backend-data',
          TOS_EXCEL_UPLOAD_BACKUP_ENABLED: 'true',
          TOS_PROCESS_ARTIFACT_MIRROR_ENABLED: 'true',
          TOS_PROCESS_ARTIFACT_MIRROR_BASE_URL: 'https://mirror.example.test',
          TOS_PROCESS_ARTIFACT_MIRROR_TOKEN: 'private-token',
        },
        volumes: [{ type: 'bind', source: '/srv/tos/backend-data', target: '/app/backend-data' }],
      },
    },
  })
  assert.notEqual(missingMirrorWriterId.status, 0)
  assert.match(missingMirrorWriterId.stderr, /Process artifact mirror preflight failed/)
})

test('local Beijing deployment script packages, uploads, and applies the standard server update archive', async () => {
  const deployScript = await readFile(new URL('../server/deploy-beijing-from-local.ps1.txt', import.meta.url), 'utf8')
  const deployWrapper = await readFile(new URL('../server/run-deploy-beijing-from-local.mjs', import.meta.url), 'utf8')
  const packageJson = JSON.parse(await readFile(new URL('../../package.json', import.meta.url), 'utf8'))

  assert.equal(
    packageJson.scripts['server:deploy:beijing'],
    'node scripts/server/run-deploy-beijing-from-local.mjs',
  )
  assert.equal(
    packageJson.scripts['server:deploy:beijing:http'],
    'node scripts/server/run-deploy-beijing-from-local.mjs --allow-same-origin-cloudreve --allow-insecure-http',
  )
  assert.equal(
    packageJson.scripts['server:deploy:beijing:http:dry-run'],
    'node scripts/server/run-deploy-beijing-from-local.mjs --dry-run --skip-fetch --allow-same-origin-cloudreve --allow-insecure-http',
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
  assert.doesNotMatch(deployScript, /TOS_EXPECTED_IDENTITY_USER_COUNT=\d+/)
  assert.match(deployScript, /tos-server-update-\*\.tar\.gz/)
  assert.match(deployScript, /\$RemoteSourceDir = "\/home\/tosadmin\/TOS-source"/)
  assert.match(deployScript, /\$remoteReleaseDir = "\$RemoteSourceDir\/release\/server"/)
  assert.match(deployScript, /\$RemoteDeployDir = "\/home\/tosadmin\/TOS"/)
  assert.match(deployScript, /\$remoteUploadsDir = "\$RemoteDeployDir\/.deploy_uploads"/)
  assert.match(deployScript, /scp/)
  assert.match(deployScript, /ssh/)
  assert.match(deployScript, /deploy\/apply-server-update\.sh/)
  assert.doesNotMatch(deployScript, /deploy\/configure-beijing-integrated-http-edge\.sh/)
  assert.doesNotMatch(deployScript, /TOS_ACCEPT_INSECURE_HTTP_LOGIN_RISK=YES/)
  assert.doesNotMatch(deployScript, /sudo env/)
  assert.match(deployScript, /BACKUP_ROOT="\$REMOTE_DEPLOY_DIR\/backups"/)
  assert.match(deployScript, /mkdir -m 700 -- "\$BACKUP_ROOT"/)
  assert.match(deployScript, /stat -c '%u:%g:%a' "\$BACKUP_ROOT"/)
  assert.match(deployScript, /Deployment backup root must match the deployment root owner and use mode 700/)
  assert.match(deployScript, /TOS_USE_PREBUILT_IDENTITY_JAR="\$ALLOW_SAME_ORIGIN_CLOUDREVE"/)
  assert.match(deployScript, /TOS_ENABLE_FASTAPI_IDENTITY="\$ALLOW_SAME_ORIGIN_CLOUDREVE"/)
  assert.match(deployScript, /TOS_ENABLE_IDENTITY_MINIO_SHARED="\$ALLOW_SAME_ORIGIN_CLOUDREVE"/)
  assert.match(deployScript, /TOS_RUN_OBSERVER_ENABLED="\$ALLOW_SAME_ORIGIN_CLOUDREVE"/)
  assert.match(deployScript, /GRACEFUL_DEPLOY_ENABLED="\$\{10:-0\}"/)
  assert.match(deployScript, /PRESERVE_RUN_OBSERVER="\$\{11:-0\}"/)
  assert.match(deployScript, /VALIDATE_CANDIDATES_BEFORE_SWITCH="\$\{12:-0\}"/)
  assert.match(deployScript, /TOS_GRACEFUL_DEPLOY_ENABLED="\$GRACEFUL_DEPLOY_ENABLED"/)
  assert.match(deployScript, /TOS_PRESERVE_RUN_OBSERVER="\$PRESERVE_RUN_OBSERVER"/)
  assert.match(deployScript, /TOS_VALIDATE_CANDIDATES_BEFORE_SWITCH="\$VALIDATE_CANDIDATES_BEFORE_SWITCH"/)
  assert.match(deployScript, /TOS_RUN_OBSERVER_ENV_FILE=deploy\/private\/run-observer\.env/)
  assert.match(deployScript, /PUBLIC_PROBE_ORIGIN=http:\/\/172\.16\.8\.13/)
  assert.match(deployScript, /IDENTITY_COMPOSE_FILE=docker-compose\.identity-staging\.yml/)
  assert.match(deployScript, /TOS_ALLOW_INSECURE_HTTP="\$ALLOW_INSECURE_HTTP"/)
  assert.match(deployScript, /TOS_IDENTITY_COMPOSE_FILE="\$IDENTITY_COMPOSE_FILE"/)
  assert.match(deployScript, /TOS_PUBLIC_PROBE_ORIGIN="\$PUBLIC_PROBE_ORIGIN"/)
  assert.match(deployWrapper, /allowsameorigincloudreve/)
  assert.match(deployWrapper, /allowinsecurehttp/)
  assert.match(deployWrapper, /gracefuldeploy/)
  assert.match(deployWrapper, /preserverunobserver/)
  assert.match(deployWrapper, /validatecandidatesbeforeswitch/)
  assert.match(deployScript, /\[switch\]\$GracefulDeploy/)
  assert.match(deployScript, /\[switch\]\$PreserveRunObserver/)
  assert.match(deployScript, /\[switch\]\$ValidateCandidatesBeforeSwitch/)
  assert.match(deployScript, /\$gracefulDeployValue/)
  assert.match(deployScript, /\$preserveRunObserverValue/)
  assert.match(deployScript, /\$validateCandidatesBeforeSwitchValue/)
  assert.match(deployScript, /\$GracefulDeploy -and \$ValidateCandidatesBeforeSwitch/)
  assert.match(deployScript, /\$PreserveRunObserver -and -not \$AllowSameOriginCloudreve/)
  assert.match(
    deployScript,
    /\$allowInsecureHttpValue,\s*\$gracefulDeployValue,\s*\$preserveRunObserverValue,\s*\$validateCandidatesBeforeSwitchValue\s*\)/,
  )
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
  assert.match(deployScript, /function ConvertTo-PosixSingleQuoted/)
  assert.match(deployScript, /Invoke-External -File ssh -Arguments @\("-n", \$RemoteTarget, \$remoteCommand\)/)
  assert.match(deployScript, /& ssh -n \$RemoteTarget \$cleanupCommand/)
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

test('Beijing remote apply invokes the common validator in single-mount mode', {
  skip: resolveBehaviorBashCommand() ? false : 'No native Bash fixture runtime is available.',
}, async (testContext) => {
  const fixture = await runBeijingApplyFixture(testContext)

  assert.equal(fixture.result.status, 0, fixture.result.stderr)
  const validatorCalls = (await readFile(fixture.pythonArgvLog, 'utf8'))
    .split(/\r?\n/)
    .filter((line) => line.includes('validate-backend-persistence.py'))
  assert.equal(validatorCalls.length, 3)
  assert.match(validatorCalls[0], /\t--input-kind\tprepare/)
  assert.match(validatorCalls[1], /\t--input-kind\tcompose/)
  assert.match(validatorCalls[2], /\t--input-kind\tinspect/)
  for (const call of validatorCalls) {
    assert.match(call, /\t--expected-container-dir\t\/app\/backend-data/)
    assert.doesNotMatch(call, /--expected-shared-uploads-host-dir/)
  }
  assert.match(validatorCalls[2], new RegExp(`\\t--expected-image-id\\t${newBuildImageId}`))
  const dockerCommands = await readFile(fixture.commandLog, 'utf8')
  assert.match(dockerCommands, /config --format json/)
  assert.match(dockerCommands, /docker image inspect --format \{\{\.Id\}\}/)
  assert.doesNotMatch(dockerCommands, /config --images tos-backend|images -q tos-backend/)
})

test('Beijing HTTP remote apply reuses the edge baseline and forwards the same-origin profile', {
  skip: resolveBehaviorBashCommand() ? false : 'No native Bash fixture runtime is available.',
}, async (testContext) => {
  const fixture = await runBeijingApplyFixture(testContext, {
    portalPublicUrl: 'http://tos.example.test/tos/',
    identityPublicBaseUrl: 'http://tos.example.test/tos/identity-api',
    cloudrevePublicBaseUrl: 'http://tos.example.test/tos/cloudreve/',
    allowSameOriginCloudreve: true,
    allowInsecureHttp: true,
  })

  assert.equal(fixture.result.status, 0, fixture.result.stderr)
  const dockerCommands = await readFile(fixture.commandLog, 'utf8')
  assert.doesNotMatch(dockerCommands, /(^|\r?\n)env(?:\s|$)/)
  assert.match(dockerCommands, /--profile run-observer/)
  assert.match(dockerCommands, /docker-compose\.identity-staging\.yml/)
  assert.match(dockerCommands, /docker-compose\.identity-prebuilt\.yml/)
  assert.match(dockerCommands, /docker-compose\.fastapi-identity\.yml/)
  assert.match(dockerCommands, /docker-compose\.identity-minio-shared\.yml/)
  assert.match(dockerCommands, /run-observer\.compose\.yml/)
  assert.match(dockerCommands, /exec -T tos-backend printenv TOS_FASTAPI_IDENTITY_MODE/)
  assert.match(dockerCommands, /exec -T run-observer python -c/)

  const curlUrls = (await readFile(fixture.curlUrlLog, 'utf8')).split(/\r?\n/).filter(Boolean)
  assert(curlUrls.includes('http://172.16.8.13/tos/'))
  assert(curlUrls.includes('http://172.16.8.13/tos/desktop-api/api/system/config/installer-versions'))
  assert(
    curlUrls.includes('http://172.16.8.13/tos/identity-api/api/v1/auth/capabilities'),
    `Unexpected Beijing HTTP probe URLs: ${JSON.stringify(curlUrls)}`,
  )
  assert(curlUrls.includes('http://172.16.8.13/tos/cloudreve/api/v4/site/ping'))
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

test('Beijing wrapper resets CP936 stdin to UTF-8 before evaluating deployment source', async (testContext) => {
  if (process.platform !== 'win32' || !isCommandAvailable('powershell.exe')) {
    testContext.skip('Windows PowerShell 5.1 is required for this encoding boundary test.')
    return
  }

  const windowsPowerShellVersion = spawnSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', '$PSVersionTable.PSVersion.Major'],
    { encoding: 'utf8' },
  )
  if (windowsPowerShellVersion.status !== 0 || windowsPowerShellVersion.stdout.trim() !== '5') {
    testContext.skip('Windows PowerShell 5.1 is required for this encoding boundary test.')
    return
  }

  const fixtureRoot = await mkdtemp(join(tmpdir(), 'tos-beijing-wrapper-encoding-'))
  testContext.after(() => rm(fixtureRoot, { recursive: true, force: true }))
  const fixtureServerDir = join(fixtureRoot, 'scripts', 'server')
  await mkdir(fixtureServerDir, { recursive: true })

  const wrapperSource = await readFile(
    new URL('../server/run-deploy-beijing-from-local.mjs', import.meta.url),
    'utf8',
  )
  const instrumentedWrapperSource = wrapperSource.replace(
    'const powershellCommand = [',
    [
      'const powershellCommand = [',
      "  '[Console]::InputEncoding = [Text.Encoding]::GetEncoding(936)',",
    ].join('\n'),
  )
  assert.notEqual(instrumentedWrapperSource, wrapperSource)

  const wrapperPath = join(fixtureServerDir, 'run-deploy-beijing-from-local.mjs')
  await writeFile(wrapperPath, instrumentedWrapperSource, 'utf8')
  const deployFixture = Buffer.from([
    'param()',
    'if ($PSVersionTable.PSVersion.Major -ne 5) { throw "WINDOWS_POWERSHELL_5_REQUIRED" }',
    '$expectedChinese = [string]::Concat([char]0x4E2D, [char]0x6587)',
    'if ("中文" -ne $expectedChinese) { throw "UTF8_STDIN_CORRUPTED" }',
    '# 中文注释。',
    'throw "UTF8_STDIN_BOUNDARY_OK"',
    '',
  ].join('\n'), 'utf8')
  await writeFile(
    join(fixtureServerDir, 'deploy-beijing-from-local.ps1.txt'),
    deployFixture,
  )

  const fallbackPath = (process.env.PATH ?? '')
    .split(';')
    .filter((pathEntry) => pathEntry && !existsSync(join(pathEntry, 'pwsh.exe')))
    .join(';')
  const result = spawnSync(process.execPath, [wrapperPath], {
    cwd: fixtureRoot,
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: fallbackPath,
    },
    timeout: 15_000,
  })

  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /UTF8_STDIN_BOUNDARY_OK/)
  assert.doesNotMatch(result.stderr, /WINDOWS_POWERSHELL_5_REQUIRED|UTF8_STDIN_CORRUPTED/)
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
$scriptSource = [System.IO.File]::ReadAllText(
  $env:TOS_DEPLOY_SCRIPT_PATH,
  [System.Text.Encoding]::UTF8
)
$scriptAst = [System.Management.Automation.Language.Parser]::ParseInput(
  $scriptSource,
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

test('Beijing scp sends validated absolute SFTP paths without shell quote characters', async (testContext) => {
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
$scriptSource = [System.IO.File]::ReadAllText(
  $env:TOS_DEPLOY_SCRIPT_PATH,
  [System.Text.Encoding]::UTF8
)
$scriptAst = [System.Management.Automation.Language.Parser]::ParseInput(
  $scriptSource,
  [ref]$tokens,
  [ref]$parseErrors
)
if ($parseErrors.Count -gt 0) {
  throw "Deployment script could not be parsed."
}

$requiredFunctions = @("Assert-AbsolutePosixPath", "Invoke-ScpFile")
foreach ($functionName in $requiredFunctions) {
  $functionAst = $scriptAst.Find({
    param($node)
    $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and
      $node.Name -eq $functionName
  }, $true)
  if ($null -eq $functionAst) {
    throw "SCP boundary helper was not found."
  }
  Invoke-Expression $functionAst.Extent.Text
}

$script:CapturedScpArguments = $null
function Invoke-External {
  param([string]$File, [string[]]$Arguments = @())
  if ($File -ne "scp") {
    throw "Unexpected external command."
  }
  $script:CapturedScpArguments = @($Arguments)
  $global:LASTEXITCODE = 0
}

Invoke-ScpFile -LocalPath "C:\fixture path\package.tar.gz" -RemoteTarget "deploy_user@beijing.example.invalid" -RemotePath "/home/deploy_user/TOS-source/release/server/package.tar.gz"
$unsafePathRejected = $false
try {
  Invoke-ScpFile -LocalPath "C:\fixture\package.tar.gz" -RemoteTarget "deploy_user@beijing.example.invalid" -RemotePath "-oProxyCommand=unsafe"
} catch {
  $unsafePathRejected = $true
}
[PSCustomObject]@{
  arguments = $script:CapturedScpArguments
  unsafePathRejected = $unsafePathRejected
} | ConvertTo-Json -Compress
`

  const { stdout, stderr } = await execFileAsync(
    powershell,
    ['-NoProfile', '-NonInteractive', '-Command', runtimeCheck],
    {
      env: {
        ...process.env,
        TOS_DEPLOY_SCRIPT_PATH: deployScriptPath,
      },
    },
  )
  const scpResult = JSON.parse(stdout.trim().split(/\r?\n/).at(-1))

  assert.deepEqual(scpResult.arguments, [
    '--',
    'C:\\fixture path\\package.tar.gz',
    'deploy_user@beijing.example.invalid:/home/deploy_user/TOS-source/release/server/package.tar.gz',
  ])
  assert.equal(scpResult.unsafePathRejected, true)
  assert.equal(stderr.trim(), '')
})

test('Beijing deployment validates parameters and preserves argv through real remote Bash parsing', async (testContext) => {
  const powershell = resolvePowerShellCommand()
  const bashCommand = resolveBehaviorBashCommand()
  if (!powershell || !bashCommand) {
    testContext.skip('PowerShell and Bash runtimes are required for this boundary test.')
    return
  }

  const fixtureRoot = await mkdtemp(join(tmpdir(), 'tos-remote-shell-boundary-'))
  testContext.after(() => rm(fixtureRoot, { recursive: true, force: true }))
  const bashEnvironmentPath = join(fixtureRoot, 'remote-bash-env.sh')
  const remoteArgvLog = join(fixtureRoot, 'remote-argv.log')
  const canaryPath = join(fixtureRoot, 'command-injection-canary')
  const bashRemoteArgvLog = toBashPath(bashCommand, remoteArgvLog)
  const bashCanaryPath = toBashPath(bashCommand, canaryPath)
  await writeText(bashEnvironmentPath, String.raw`bash() {
  : > "$TOS_REMOTE_ARGV_LOG"
  for argument in "$@"; do
    printf '%s\n' "$argument" >> "$TOS_REMOTE_ARGV_LOG"
  done
}
`)

  const deployScriptPath = fileURLToPath(
    new URL('../server/deploy-beijing-from-local.ps1.txt', import.meta.url),
  )
  const runtimeCheck = String.raw`
$tokens = $null
$parseErrors = $null
$scriptSource = [System.IO.File]::ReadAllText(
  $env:TOS_DEPLOY_SCRIPT_PATH,
  [System.Text.Encoding]::UTF8
)
$scriptAst = [System.Management.Automation.Language.Parser]::ParseInput(
  $scriptSource,
  [ref]$tokens,
  [ref]$parseErrors
)
if ($parseErrors.Count -gt 0) {
  throw "Deployment script could not be parsed."
}

$requiredFunctions = @(
  "New-Utf8NoBomTemporaryFile",
  "ConvertTo-PosixSingleQuoted",
  "Assert-AbsolutePosixPath",
  "Assert-BeijingRemoteParameters",
  "Invoke-ScpFile",
  "Invoke-RemoteBashScript"
)
foreach ($functionName in $requiredFunctions) {
  $functionAst = $scriptAst.Find({
    param($node)
    $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and
      $node.Name -eq $functionName
  }, $true)
  if ($null -eq $functionAst) {
    throw "Required deployment helper was not found."
  }
  Invoke-Expression $functionAst.Extent.Text
}

Assert-BeijingRemoteParameters -RemoteUser "deploy_user" -RemoteHost "beijing.example.invalid" -RemoteSourceDir "/home/deploy_user/TOS-source" -RemoteDeployDir "/home/deploy_user/TOS"

$invalidCases = @(
  @{ RemoteUser = "bad user"; RemoteHost = "host.invalid"; RemoteSourceDir = "/home/user/source"; RemoteDeployDir = "/home/user/TOS" },
  @{ RemoteUser = "user"; RemoteHost = "host.invalid;touch-PWNED"; RemoteSourceDir = "/home/user/source"; RemoteDeployDir = "/home/user/TOS" },
  @{ RemoteUser = "user"; RemoteHost = "host.invalid"; RemoteSourceDir = "relative/source"; RemoteDeployDir = "/home/user/TOS" },
  @{ RemoteUser = "user"; RemoteHost = "host.invalid"; RemoteSourceDir = "/home/user/../source"; RemoteDeployDir = "/home/user/TOS" },
  @{ RemoteUser = "user"; RemoteHost = "host.invalid"; RemoteSourceDir = "/home/user/source"; RemoteDeployDir = "/home/user/TOS;touch-PWNED" }
)
$rejectedCount = 0
foreach ($invalidCase in $invalidCases) {
  $accepted = $false
  try {
    Assert-BeijingRemoteParameters @invalidCase
    $accepted = $true
  } catch {
    $rejectedCount += 1
  }
  if ($accepted) {
    throw "Unsafe deployment parameter was accepted."
  }
}

$script:CapturedSshArguments = $null
$script:CleanupSshArguments = $null
function Invoke-External {
  param([string]$File, [string[]]$Arguments = @())
  if ($File -eq "ssh") {
    $script:CapturedSshArguments = @($Arguments)
    $previousBashEnvironment = $env:BASH_ENV
    try {
      $env:BASH_ENV = $env:TOS_BASH_ENV_PATH
      & $env:TOS_REAL_BASH -c $Arguments[2]
      if ($LASTEXITCODE -ne 0) {
        throw "Remote Bash parsing failed."
      }
    } finally {
      $env:BASH_ENV = $previousBashEnvironment
    }
  }
  $global:LASTEXITCODE = 0
}
function ssh {
  $script:CleanupSshArguments = @($args)
  $global:LASTEXITCODE = 0
}

Invoke-RemoteBashScript -RemoteTarget "deploy_user@beijing.example.invalid" -ScriptText "exit 0" -Arguments @("safe; touch $env:TOS_BASH_CANARY", "/srv/source dir/it's")

[PSCustomObject]@{
  rejectedCount = $rejectedCount
  invoke = $script:CapturedSshArguments
  cleanup = $script:CleanupSshArguments
} | ConvertTo-Json -Compress
`

  const { stdout, stderr } = await execFileAsync(
    powershell,
    ['-NoProfile', '-NonInteractive', '-Command', runtimeCheck],
    {
      env: {
        ...process.env,
        TOS_DEPLOY_SCRIPT_PATH: deployScriptPath,
        TOS_REAL_BASH: bashCommand,
        TOS_BASH_ENV_PATH: toBashPath(bashCommand, bashEnvironmentPath),
        TOS_REMOTE_ARGV_LOG: bashRemoteArgvLog,
        TOS_BASH_CANARY: bashCanaryPath,
      },
    },
  )
  const result = JSON.parse(stdout.trim().split(/\r?\n/).at(-1))

  assert.equal(result.rejectedCount, 5)
  assert.equal(result.invoke.length, 3)
  assert.deepEqual(result.invoke.slice(0, 2), ['-n', 'deploy_user@beijing.example.invalid'])
  assert.match(result.invoke[2], /^bash '\/tmp\/tos-beijing-deploy-[0-9a-f]{32}\.sh'/)
  assert.equal(
    result.invoke[2].endsWith(` 'safe; touch ${bashCanaryPath}' '/srv/source dir/it'\\''s'`),
    true,
  )
  assert.equal(result.cleanup.length, 3)
  assert.deepEqual(result.cleanup.slice(0, 2), ['-n', 'deploy_user@beijing.example.invalid'])
  assert.match(
    result.cleanup[2],
    /^rm -f -- '\/tmp\/tos-beijing-deploy-[0-9a-f]{32}\.sh'$/,
  )
  const remoteArguments = (await readFile(remoteArgvLog, 'utf8')).trim().split(/\r?\n/)
  assert.match(remoteArguments[0], /^\/tmp\/tos-beijing-deploy-[0-9a-f]{32}\.sh$/)
  assert.deepEqual(remoteArguments.slice(1), [
    `safe; touch ${bashCanaryPath}`,
    "/srv/source dir/it's",
  ])
  await assertPathDoesNotExist(canaryPath)
  assert.equal(stderr.trim(), '')
})

test('Beijing deployment rejects unsafe remote parameters before local Git or network commands', (testContext) => {
  const powershell = resolvePowerShellCommand()
  if (!powershell) {
    testContext.skip('PowerShell runtime is not available on this platform.')
    return
  }

  const deployWrapperPath = fileURLToPath(
    new URL('../server/run-deploy-beijing-from-local.mjs', import.meta.url),
  )
  const result = spawnSync(
    process.execPath,
    [
      deployWrapperPath,
      '--dry-run',
      '--skip-fetch',
      '--remote-host',
      'beijing.example.invalid;Write-Output-PWNED',
    ],
    {
      cwd: dirname(deployWrapperPath),
      encoding: 'utf8',
      timeout: 15_000,
    },
  )

  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /Invalid Beijing deployment parameter/)
  assert.doesNotMatch(result.stdout, /Checking local Git state|PWNED/)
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

test('server package builds the Identity JAR locally for the prebuilt runtime image', async () => {
  const packageScript = await readFile(new URL('./package-server-update.mjs', import.meta.url), 'utf8')
  const applyScript = await readFile(new URL('../server/apply-server-update.sh', import.meta.url), 'utf8')
  const prebuiltDockerfile = await readFile(
    new URL('../../tms-identity-service/Dockerfile.prebuilt', import.meta.url),
    'utf8',
  )
  const prebuiltCompose = await readFile(
    new URL('../../deploy/tos-identity/docker-compose.identity-prebuilt.yml', import.meta.url),
    'utf8',
  )

  assert.match(packageScript, /runIdentityJarBuild\(root\)/)
  assert.match(packageScript, /'mvn\.cmd'\s*:\s*'mvn'/)
  assert.match(packageScript, /process\.env\.TOS_MAVEN_REPO_LOCAL/)
  assert.match(packageScript, /-Dmaven\.repo\.local=/)
  assert.match(packageScript, /const args = \['-B'\]/)
  assert.match(packageScript, /args\.push\('-DskipTests', 'package'\)/)
  assert.match(packageScript, /tms-identity-service-0\.1\.0-SNAPSHOT\.jar/)
  assert.match(
    prebuiltDockerfile,
    /^ARG TOS_IDENTITY_RUNTIME_BASE=eclipse-temurin:21-jre-alpine$/m,
  )
  assert.match(prebuiltDockerfile, /^FROM \$\{TOS_IDENTITY_RUNTIME_BASE\}$/m)
  assert.match(
    prebuiltDockerfile,
    /COPY --chown=10001:10001 target\/tms-identity-service-\*\.jar \/app\/app\.jar/,
  )
  assert.doesNotMatch(prebuiltDockerfile, /\bFROM maven:/)
  assert.doesNotMatch(prebuiltDockerfile, /^\s*RUN\s+apk\b/m)
  assert.match(prebuiltDockerfile, /USER 10001:10001/)
  assert.match(prebuiltCompose, /dockerfile:\s*Dockerfile\.prebuilt/)
  assert.match(
    prebuiltCompose,
    /TOS_IDENTITY_RUNTIME_BASE:\s*\$\{TOS_IDENTITY_RUNTIME_BASE:-eclipse-temurin:21-jre-alpine\}/,
  )
  assert.match(prebuiltCompose, /test:\s*\["CMD-SHELL",\s*"kill -0 1"\]/)
  assert.doesNotMatch(applyScript, /sudo env/)
  assert.match(
    applyScript,
    /identity_build_args\+=\(--build-arg "TOS_IDENTITY_RUNTIME_BASE=\$IDENTITY_RUNTIME_BASE"\)/,
  )
  assert.match(applyScript, /docker_compose_build_identity "\$\{BUILD_ARGS\[@\]\}"/)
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
      added: ['添加版本清单'],
      improved: [],
      fixed: ['修复发布记录来源'],
      modules: [],
    },
    announcement: {
      noticeId: 'v0.9.8-beta.3.3',
      version: '0.9.8-beta.3.3',
      releaseDate: '2026-06-13',
      showPopup: true,
      level: 'feature',
      title: '本次更新内容',
      groups: [
        { title: '新增', icon: 'sparkles', items: ['添加版本清单'] },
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
    gitInfo: { ...gitInfo, subject: 'fix: 补充本地部署', author: 'Deploy Bot' },
    now: new Date('2026-06-12T03:04:05.000Z'),
  })

  assert.equal(plan.releaseManifest.version, '0.9.8-beta.3.3')
  assert.equal(plan.releaseUpdateRecord.recordKey, 'release-v0.9.8-beta.3.3')
  assert.equal(plan.releaseUpdateRecord.version, '0.9.8-beta.3.3')
  assert.equal(plan.releaseUpdateRecord.releaseDate, '2026-06-13')
  assert.equal(plan.releaseUpdateRecord.pageName, '版本发布')
  assert.equal(plan.releaseUpdateRecord.title, '发布 v0.9.8-beta.3.3')
  assert.equal(plan.releaseUpdateRecord.createdBy, 'release:semantic-release')
  assert.match(plan.releaseUpdateRecord.description, /添加版本清单/)
  assert.match(plan.releaseUpdateRecord.description, /abc123semanticrelease/)
  assert.deepEqual(plan.releaseAnnouncement, {
    noticeId: 'v0.9.8-beta.3.3',
    version: '0.9.8-beta.3.3',
    releaseDate: '2026-06-13',
    showPopup: true,
    level: 'feature',
    title: '本次更新内容',
    groups: [
      { title: '新增', icon: 'sparkles', items: ['添加版本清单'] },
    ],
  })
})

test('dry-run reports package plan without requiring a clean worktree', async () => {
  const root = await createFixture()
  const outputRoot = join(root, 'release', 'server')
  const plan = await createServerPackage({
    repoRoot: root,
    outputRoot,
    dryRun: true,
    gitInfo: { ...gitInfo, dirty: true },
    now: new Date('2026-06-12T03:04:05.000Z'),
  })

  assert.equal(plan.version, '0.9.8-beta.3.3')
  assert.equal(plan.gitDirty, true)
  assert.equal(plan.archivePath, null)
  assert.equal(plan.archiveName, 'tos-server-update-v0.9.8-beta.3.3-20260612110405-4e1c3e5.tar.gz')
  assert.equal(Object.hasOwn(plan, 'archiveSha256Path'), false)
  await assertPathDoesNotExist(outputRoot)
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

test('creates a server update archive with LF-normalized migration tools and matching hashes', async () => {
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
  assert(entries.includes('deploy/configure-beijing-integrated-http-edge.sh'))
  assert(entries.includes('deploy/migrate-backend-data.py'))
  assert(entries.includes('deploy/validate-backend-persistence.py'))
  for (const gracefulEntry of [
    'deploy/graceful-deploy-lib.sh',
    'deploy/configure-graceful-upstreams.sh',
    'deploy/nginx/tos-active-upstreams.conf.example',
  ]) {
    assert(entries.includes(gracefulEntry), `Missing graceful package entry: ${gracefulEntry}`)
  }
  assert.equal(entries.filter((entry) => entry === 'deploy/migrate-backend-data.py').length, 1)
  assert.equal(entries.filter((entry) => entry === 'deploy/validate-backend-persistence.py').length, 1)
  assert(entries.includes('app-version.json'))
  assert(entries.includes('tms-backend/app_version.py'))
  assert(entries.includes('tms-backend/data/release_updates_seed.json'))
  assert(entries.includes('tms-identity-service/pom.xml'))
  assert(entries.includes('tms-identity-service/src/main/java/Application.java'))
  assert(entries.includes('tms-identity-service/Dockerfile'))
  assert(entries.includes('tms-identity-service/Dockerfile.prebuilt'))
  assert(entries.includes('tms-identity-service/target/tms-identity-service-0.1.0-SNAPSHOT.jar'))
  assert(entries.includes('tms-identity-service/.dockerignore'))
  assert(entries.includes('deploy/tos-identity/README.md'))
  assert(entries.includes('deploy/tos-identity/docker-compose.identity.example.yml'))
  assert(entries.includes('deploy/tos-identity/docker-compose.identity-minio-shared.yml'))
  assert(entries.includes('deploy/tos-identity/nginx-public-tos-no-authelia.inc.conf'))
  assert(entries.includes('deploy/tos-identity/public-deployment-urls.env.example'))
  assert(entries.includes('run-observer/app/main.py'))
  assert(entries.includes('run-observer/agent_runtime/runtime.py'))
  assert(entries.includes('run-observer/migrations/001_initial.sql'))
  assert(entries.includes('run-observer/Dockerfile'))
  assert(entries.includes('deploy/run-observer.compose.yml'))
  assert(entries.includes('deploy/run-observer.env.example'))
  assert(entries.includes('scripts/local/cloudreve-local-proxy.mjs'))
  assert(entries.includes('scripts/local/cloudreve-sso-bridge.mjs'))
  assert(entries.includes('scripts/local/cloudreve-sso-provisioner.mjs'))
  assert(entries.includes('scripts/local/cloudreve_sso_provisioner.py'))
  assert(entries.includes('tms-frontend/dist/index.html'))
  assert(!entries.some((entry) => entry.includes('node_modules/')))
  assert(!entries.some((entry) => entry === 'tms-backend/Dockerfile'))
  assert(!entries.some((entry) => entry === 'tms-frontend/Dockerfile'))
  assert(!entries.some((entry) => entry.includes('nginx.conf')))
  assert(!entries.some((entry) => entry.includes('docker-compose.tos.yml')))
  assert(!entries.some((entry) => entry.includes('authelia/')))
  assert(!entries.some((entry) => entry.includes('sites-enabled')))
  assert(!entries.some((entry) => entry.includes('deploy/tos-identity/private/')))
  assert(!entries.some((entry) => entry.endsWith('.env')))

  const deployScript = await readFile(join(result.stagingRoot, 'deploy', 'apply-server-update.sh'), 'utf8')
  assert.equal(deployScript.includes('\r'), false)
  const persistenceValidator = await readFile(
    join(result.stagingRoot, 'deploy', 'validate-backend-persistence.py'),
    'utf8',
  )
  assert.equal(persistenceValidator.includes('\r'), false)
  const backendDataMigrator = await readFile(
    join(result.stagingRoot, 'deploy', 'migrate-backend-data.py'),
    'utf8',
  )
  assert.equal(backendDataMigrator.includes('\r'), false)
  for (const gracefulEntry of [
    'deploy/graceful-deploy-lib.sh',
    'deploy/configure-graceful-upstreams.sh',
    'deploy/nginx/tos-active-upstreams.conf.example',
  ]) {
    const gracefulContent = await readFile(join(result.stagingRoot, gracefulEntry), 'utf8')
    assert.equal(gracefulContent.includes('\r'), false, `${gracefulEntry} must use LF`)
  }

  const archivedMigrator = await extractTarEntry(
    result.archivePath,
    'deploy/migrate-backend-data.py',
  )
  const archivedValidator = await extractTarEntry(
    result.archivePath,
    'deploy/validate-backend-persistence.py',
  )
  assert.equal(archivedMigrator.includes('\r'), false)
  assert.equal(archivedValidator.includes('\r'), false)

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
  for (const gracefulEntry of [
    'deploy/graceful-deploy-lib.sh',
    'deploy/configure-graceful-upstreams.sh',
    'deploy/nginx/tos-active-upstreams.conf.example',
  ]) {
    assert(manifest.includedPaths.includes(gracefulEntry))
  }
  assert(!manifest.includedPaths.some((entry) => entry.includes('sites-enabled')))
  assert(!manifest.includedPaths.includes('deploy/tos-identity'))
  const frontendIndexDigest = sha256('<html></html>\n')
  assert.deepEqual(manifest.frontendDist, {
    algorithm: 'sha256',
    fileCount: 1,
    treeSha256: sha256(`index.html\0${frontendIndexDigest}\n`),
    files: [
      {
        path: 'index.html',
        sha256: frontendIndexDigest,
      },
    ],
  })
  assert.deepEqual(manifest.migrationTools, [
    {
      path: 'deploy/migrate-backend-data.py',
      sha256: sha256(archivedMigrator),
    },
    {
      path: 'deploy/validate-backend-persistence.py',
      sha256: sha256(archivedValidator),
    },
  ])
  assert.equal(
    sha256(await readFile(join(result.stagingRoot, 'deploy', 'migrate-backend-data.py'))),
    manifest.migrationTools[0].sha256,
  )
  assert.equal(
    sha256(await readFile(join(result.stagingRoot, 'deploy', 'validate-backend-persistence.py'))),
    manifest.migrationTools[1].sha256,
  )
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
  assert.equal(result.archiveSha256Path, `${result.archivePath}.sha256`)
  const sidecar = await readFile(result.archiveSha256Path, 'utf8')
  assert.equal(sidecar, `${sha256(await readFile(result.archivePath))}  ${result.archiveName}\n`)
})

test('removes a stale sidecar when tar creation fails', async () => {
  const root = await createFixture()
  const outputRoot = join(root, 'release', 'server')
  const archiveName = 'tos-server-update-v0.9.8-beta.3.3-20260612110405-4e1c3e5.tar.gz'
  const archivePath = join(outputRoot, archiveName)
  await writeText(`${archivePath}.sha256`, 'stale sidecar\n')

  await assert.rejects(
    () => createServerPackage({
      repoRoot: root,
      outputRoot,
      gitInfo,
      skipBuild: true,
      now: new Date('2026-06-12T03:04:05.000Z'),
      runCommand: async (executable) => {
        if (executable === 'tar') {
          throw new Error('simulated tar failure')
        }
        throw new Error(`Unexpected command: ${executable}`)
      },
    }),
    /simulated tar failure/,
  )

  await assertPathDoesNotExist(`${archivePath}.sha256`)
  await assertNoTemporarySidecars(outputRoot, archiveName)
})

test('removes a stale sidecar when archive hash reading fails', async () => {
  const root = await createFixture()
  const outputRoot = join(root, 'release', 'server')
  const archiveName = 'tos-server-update-v0.9.8-beta.3.3-20260612110405-4e1c3e5.tar.gz'
  const archivePath = join(outputRoot, archiveName)
  await writeText(`${archivePath}.sha256`, 'stale sidecar\n')

  await assert.rejects(
    () => createServerPackage({
      repoRoot: root,
      outputRoot,
      gitInfo,
      skipBuild: true,
      now: new Date('2026-06-12T03:04:05.000Z'),
      runCommand: async (executable) => {
        if (executable === 'tar') {
          await rm(archivePath, { force: true })
          return
        }
        throw new Error(`Unexpected command: ${executable}`)
      },
    }),
    /ENOENT/,
  )

  await assertPathDoesNotExist(`${archivePath}.sha256`)
  await assertNoTemporarySidecars(outputRoot, archiveName)
})

test('removes a stale sidecar and temporary sidecar when sidecar writing fails', async () => {
  const root = await createFixture()
  const outputRoot = join(root, 'release', 'server')
  const archiveName = 'tos-server-update-v0.9.8-beta.3.3-20260612110405-4e1c3e5.tar.gz'
  const archivePath = join(outputRoot, archiveName)
  await writeText(`${archivePath}.sha256`, 'stale sidecar\n')

  await assert.rejects(
    () => createServerPackage({
      repoRoot: root,
      outputRoot,
      gitInfo,
      skipBuild: true,
      now: new Date('2026-06-12T03:04:05.000Z'),
      sidecarFileOperations: {
        writeFile: async () => {
          throw new Error('simulated sidecar write failure')
        },
      },
    }),
    /simulated sidecar write failure/,
  )

  await assertPathDoesNotExist(`${archivePath}.sha256`)
  await assertNoTemporarySidecars(outputRoot, archiveName)
})

test('removes a stale sidecar and temporary sidecar when sidecar rename fails', async () => {
  const root = await createFixture()
  const outputRoot = join(root, 'release', 'server')
  const archiveName = 'tos-server-update-v0.9.8-beta.3.3-20260612110405-4e1c3e5.tar.gz'
  const archivePath = join(outputRoot, archiveName)
  await writeText(`${archivePath}.sha256`, 'stale sidecar\n')

  await assert.rejects(
    () => createServerPackage({
      repoRoot: root,
      outputRoot,
      gitInfo,
      skipBuild: true,
      now: new Date('2026-06-12T03:04:05.000Z'),
      sidecarFileOperations: {
        rename: async () => {
          throw new Error('simulated sidecar rename failure')
        },
      },
    }),
    /simulated sidecar rename failure/,
  )

  await assertPathDoesNotExist(`${archivePath}.sha256`)
  await assertNoTemporarySidecars(outputRoot, archiveName)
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
  await writeText(
    join(root, 'scripts', 'server', 'configure-beijing-integrated-http-edge.sh'),
    '#!/usr/bin/env bash\r\n',
  )
  await writeText(
    join(root, 'scripts', 'server', 'validate-backend-persistence.py'),
    'print("validate persistence")\r\n',
  )
  await writeText(
    join(root, 'scripts', 'server', 'migrate-backend-data.py'),
    'print("migrate backend data")\r\n',
  )
  await writeText(
    join(root, 'scripts', 'server', 'graceful-deploy-lib.sh'),
    '#!/usr/bin/env bash\r\n',
  )
  await writeText(
    join(root, 'scripts', 'server', 'configure-graceful-upstreams.sh'),
    '#!/usr/bin/env bash\r\n',
  )
  await writeText(
    join(root, 'deploy', 'nginx', 'tos-active-upstreams.conf.example'),
    'upstream tos_backend_active {\r\n    server 127.0.0.1:18000;\r\n}\r\n',
  )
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
  await writeText(join(root, 'tms-identity-service', 'Dockerfile.prebuilt'), 'FROM eclipse-temurin:21-jre\n')
  await writeText(join(root, 'tms-identity-service', '.dockerignore'), '.env*\ntarget/\n')
  await writeText(
    join(root, 'tms-identity-service', 'target', 'tms-identity-service-0.1.0-SNAPSHOT.jar'),
    'fixture-jar\n',
  )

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
    join(root, 'deploy', 'tos-identity', 'docker-compose.identity-prebuilt.yml'),
    'services:\n  tos-identity:\n    build:\n      dockerfile: Dockerfile.prebuilt\n',
  )
  await writeText(
    join(root, 'deploy', 'tos-identity', 'docker-compose.identity-minio-shared.yml'),
    'services:\n  tos-identity:\n    networks:\n      - tos-network\n      - minio-shared\n',
  )
  await writeText(
    join(root, 'deploy', 'tos-identity', 'docker-compose.fastapi-identity.yml'),
    'services:\n  tos-backend:\n    env_file: ./private/tos-fastapi-identity.env\n',
  )
  await writeText(
    join(root, 'deploy', 'tos-identity', 'nginx-cloudreve-integrated.locations.conf'),
    'location /tos/cloudreve/ { proxy_pass http://127.0.0.1:15212; }\n',
  )
  await writeText(
    join(root, 'deploy', 'tos-identity', 'cloudreve-sso-bridge.service.example'),
    '[Service]\nExecStart=/usr/bin/node cloudreve-local-proxy.mjs\n',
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
  await writeText(join(root, 'scripts', 'local', 'cloudreve-local-proxy.mjs'), 'export {}\n')
  await writeText(join(root, 'scripts', 'local', 'cloudreve-sso-bridge.mjs'), 'export {}\n')
  await writeText(join(root, 'scripts', 'local', 'cloudreve-sso-provisioner.mjs'), 'export {}\n')
  await writeText(join(root, 'scripts', 'local', 'cloudreve_sso_provisioner.py'), '# fixture\n')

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

async function extractTarEntry(archivePath, entryPath) {
  const { stdout } = await execFileAsync('tar', ['-xOf', archivePath, entryPath])
  return stdout
}

async function assertNoTemporarySidecars(outputRoot, archiveName) {
  const entries = await readdir(outputRoot)
  assert.equal(entries.some((entry) => entry.startsWith(`.${archiveName}.sha256-`)), false)
}

function sha256(content) {
  return createHash('sha256').update(content).digest('hex')
}
