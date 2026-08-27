import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, existsSync } from 'node:fs'
import { cp, mkdir, mkdtemp, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { validateAppVersion } from './sync-version.mjs'

const scriptDir = dirname(fileURLToPath(import.meta.url))
const defaultRepoRoot = resolve(scriptDir, '..', '..')
const defaultBackendUrl = '/tos/desktop-api'
const packageKind = 'tos-server-update'
const defaultSidecarFileOperations = { mkdtemp, rename, rm, writeFile }
const migrationToolPaths = [
  {
    source: 'scripts/server/migrate-backend-data.py',
    target: 'deploy/migrate-backend-data.py',
  },
  {
    source: 'scripts/server/validate-backend-persistence.py',
    target: 'deploy/validate-backend-persistence.py',
  },
]
const edgeConfiguratorPath = {
  source: 'scripts/server/configure-beijing-integrated-http-edge.sh',
  target: 'deploy/configure-beijing-integrated-http-edge.sh',
}
const gracefulDeployPaths = [
  {
    source: 'scripts/server/graceful-deploy-lib.sh',
    target: 'deploy/graceful-deploy-lib.sh',
  },
  {
    source: 'scripts/server/configure-graceful-upstreams.sh',
    target: 'deploy/configure-graceful-upstreams.sh',
  },
  {
    source: 'deploy/nginx/tos-active-upstreams.conf.example',
    target: 'deploy/nginx/tos-active-upstreams.conf.example',
  },
]

const deployablePaths = [
  'app-version.json',
  'tms-backend/app_version.py',
  'tms-backend/main.py',
  'tms-backend/backend_launcher.py',
  'tms-backend/requirements.txt',
  'tms-backend/api',
  'tms-backend/data',
  'tms-backend/modules',
  'tms-backend/scripts',
  'tms-backend/templates',
  'tms-backend/utils',
  'tms-identity-service/pom.xml',
  'tms-identity-service/src',
  'tms-identity-service/Dockerfile',
  'tms-identity-service/Dockerfile.prebuilt',
  'tms-identity-service/.dockerignore',
  'tms-identity-service/target/tms-identity-service-0.1.0-SNAPSHOT.jar',
  'deploy/tos-identity/README.md',
  'deploy/tos-identity/docker-compose.identity.example.yml',
  'deploy/tos-identity/docker-compose.identity-prebuilt.yml',
  'deploy/tos-identity/docker-compose.identity-minio-shared.yml',
  'deploy/tos-identity/docker-compose.fastapi-identity.yml',
  'deploy/tos-identity/nginx-cloudreve-independent-server.example.conf',
  'deploy/tos-identity/nginx-cloudreve-integrated.locations.conf',
  'deploy/tos-identity/cloudreve-sso-bridge.service.example',
  'deploy/tos-identity/nginx-fastapi-auth.inc.conf',
  'deploy/tos-identity/nginx-identity-rate-limit.http.conf',
  'deploy/tos-identity/nginx-identity.locations.conf',
  'deploy/tos-identity/nginx-public-tos-no-authelia.inc.conf',
  'deploy/tos-identity/public-deployment-urls.env.example',
  'scripts/local/cloudreve-local-proxy.mjs',
  'scripts/local/cloudreve-sso-bridge.mjs',
  'scripts/local/cloudreve-sso-provisioner.mjs',
  'scripts/local/cloudreve_sso_provisioner.py',
  'run-observer/app',
  'run-observer/agent_runtime',
  'run-observer/contracts',
  'run-observer/migrations',
  'run-observer/requirements.txt',
  'run-observer/Dockerfile',
  'run-observer/.dockerignore',
  'run-observer/.env.example',
  'run-observer/docker-compose.fragment.yml',
  'run-observer/README.md',
  'deploy/run-observer.compose.yml',
  'deploy/run-observer.env.example',
  'tms-frontend/index.html',
  'tms-frontend/package.json',
  'tms-frontend/package-lock.json',
  'tms-frontend/tsconfig.json',
  'tms-frontend/tsconfig.node.json',
  'tms-frontend/vite.config.ts',
  'tms-frontend/src',
  'tms-frontend/dist',
]

export function buildArchiveName({ version, stamp, gitShortSha }) {
  return `tos-server-update-v${validateAppVersion(version)}-${stamp}-${gitShortSha}.tar.gz`
}

export async function validateReleaseMetadata(repoRoot = defaultRepoRoot) {
  const root = resolve(repoRoot)
  const appVersion = await readJson(resolve(root, 'app-version.json'))
  const releaseNotes = await readJson(
    resolve(root, 'tms-frontend', 'src', 'shared', 'version', 'releaseNotes.json'),
  )
  const version = validateAppVersion(appVersion.version)
  const releaseManifest = await readOptionalReleaseManifest(root, version)

  if (releaseNotes.version !== version) {
    throw new Error(
      `releaseNotes.json version mismatch: expected ${version}, got ${releaseNotes.version}`,
    )
  }

  if (!hasReleaseNotesContent(releaseNotes)) {
    throw new Error('releaseNotes.json must contain at least one added, improved, or fixed item')
  }

  return { version, releaseNotes, releaseManifest }
}

export async function createServerPackage({
  repoRoot = defaultRepoRoot,
  outputRoot,
  dryRun = false,
  allowDirty = false,
  skipBuild = false,
  backendUrl = defaultBackendUrl,
  gitInfo,
  now = new Date(),
  runCommand: commandRunner = runCommand,
  sidecarFileOperations,
} = {}) {
  const root = resolve(repoRoot)
  const releaseMetadata = await validateReleaseMetadata(root)
  const resolvedGitInfo = gitInfo ?? await readGitInfo(root)
  const stamp = formatShanghaiTimestamp(now)
  const archiveName = buildArchiveName({
    version: releaseMetadata.version,
    stamp,
    gitShortSha: resolvedGitInfo.shortSha,
  })
  const resolvedOutputRoot = outputRoot
    ? resolve(outputRoot)
    : resolve(root, 'release', 'server')
  const archivePath = resolve(resolvedOutputRoot, archiveName)
  const archiveSha256Path = `${archivePath}.sha256`
  const resolvedSidecarFileOperations = {
    ...defaultSidecarFileOperations,
    ...sidecarFileOperations,
  }
  const packagePlan = {
    kind: packageKind,
    version: releaseMetadata.version,
    createdAt: now.toISOString(),
    gitRemote: resolvedGitInfo.remote,
    gitBranch: resolvedGitInfo.branch,
    gitCommit: resolvedGitInfo.commit,
    gitShortSha: resolvedGitInfo.shortSha,
    gitDirty: resolvedGitInfo.dirty,
    backendUrl,
    archiveName,
    releaseManifest: releaseMetadata.releaseManifest,
    releaseUpdateRecord: buildReleaseUpdateRecord({
      version: releaseMetadata.version,
      releaseNotes: releaseMetadata.releaseNotes,
      releaseManifest: releaseMetadata.releaseManifest,
      gitInfo: resolvedGitInfo,
      now,
    }),
    releaseAnnouncement: buildReleaseAnnouncement({
      version: releaseMetadata.version,
      releaseManifest: releaseMetadata.releaseManifest,
    }),
    archivePath: dryRun ? null : archivePath,
    stagingRoot: null,
    includedPaths: [
      ...deployablePaths,
      ...gracefulDeployPaths.map(({ target }) => target),
    ],
  }

  if (dryRun) {
    return packagePlan
  }

  if (resolvedGitInfo.dirty && !allowDirty) {
    throw new Error('Cannot create a formal server package from a dirty worktree; use a clean worktree')
  }

  if (!skipBuild) {
    await runFrontendBuild(root, backendUrl)
    await runIdentityJarBuild(root)
  }

  await assertDeployablePathsExist(root)
  await mkdir(resolvedOutputRoot, { recursive: true })
  await resolvedSidecarFileOperations.rm(archiveSha256Path, { force: true })

  const stagingRoot = await mkdtemp(join(tmpdir(), 'tos-server-update-'))
  await stageDeployableFiles({
    repoRoot: root,
    stagingRoot,
    manifest: toPortableManifest(packagePlan),
  })
  await commandRunner('tar', [
    '-czf',
    archivePath,
    '-C',
    stagingRoot,
    'deploy',
    'app-version.json',
    'tms-backend',
    'tms-identity-service',
    'run-observer',
    'scripts',
    'tms-frontend',
  ])
  const archiveSha256 = await calculateFileSha256FromStream(archivePath)
  await writeArchiveSha256Sidecar({
    archiveSha256Path,
    archiveSha256,
    fileOperations: resolvedSidecarFileOperations,
  })

  return {
    ...packagePlan,
    archivePath,
    archiveSha256Path,
    stagingRoot,
  }
}

function toPortableManifest(packagePlan) {
  const {
    archivePath: _archivePath,
    stagingRoot: _stagingRoot,
    ...manifest
  } = packagePlan
  return manifest
}

async function stageDeployableFiles({ repoRoot, stagingRoot, manifest }) {
  for (const relativePath of deployablePaths) {
    await copyPath(repoRoot, stagingRoot, relativePath)
  }

  await copyTextFileWithLf(
    repoRoot,
    stagingRoot,
    'scripts/server/apply-server-update.sh',
    'deploy/apply-server-update.sh',
  )
  await copyTextFileWithLf(
    repoRoot,
    stagingRoot,
    edgeConfiguratorPath.source,
    edgeConfiguratorPath.target,
  )
  for (const gracefulPath of gracefulDeployPaths) {
    await copyTextFileWithLf(
      repoRoot,
      stagingRoot,
      gracefulPath.source,
      gracefulPath.target,
    )
  }
  const migrationTools = []
  for (const tool of migrationToolPaths) {
    await copyTextFileWithLf(repoRoot, stagingRoot, tool.source, tool.target)
    migrationTools.push({
      path: tool.target,
      sha256: await calculateStagedFileSha256(resolve(stagingRoot, tool.target)),
    })
  }
  const frontendDist = await buildFrontendDistManifest(
    resolve(stagingRoot, 'tms-frontend', 'dist'),
  )
  await writeJson(resolve(stagingRoot, 'deploy', 'manifest.json'), {
    ...manifest,
    frontendDist,
    migrationTools: migrationTools.sort((left, right) => left.path.localeCompare(right.path)),
  })
}

async function buildFrontendDistManifest(distRoot) {
  const files = []

  async function walk(currentRoot, portablePrefix = '') {
    const entries = await readdir(currentRoot, { withFileTypes: true })
    entries.sort((left, right) => left.name < right.name ? -1 : left.name > right.name ? 1 : 0)

    for (const entry of entries) {
      const portablePath = portablePrefix ? `${portablePrefix}/${entry.name}` : entry.name
      const absolutePath = resolve(currentRoot, entry.name)
      if (entry.isSymbolicLink()) {
        throw new Error(`Frontend dist must not contain symbolic links: ${portablePath}`)
      }
      if (entry.isDirectory()) {
        await walk(absolutePath, portablePath)
        continue
      }
      if (!entry.isFile()) {
        throw new Error(`Frontend dist contains an unsupported entry: ${portablePath}`)
      }
      files.push({
        path: portablePath,
        sha256: await calculateStagedFileSha256(absolutePath),
      })
    }
  }

  await walk(distRoot)
  files.sort((left, right) => left.path < right.path ? -1 : left.path > right.path ? 1 : 0)
  if (!files.some((entry) => entry.path === 'index.html')) {
    throw new Error('Frontend dist must contain index.html')
  }

  const treeHash = createHash('sha256')
  for (const entry of files) {
    treeHash.update(entry.path)
    treeHash.update('\0')
    treeHash.update(entry.sha256)
    treeHash.update('\n')
  }

  return {
    algorithm: 'sha256',
    fileCount: files.length,
    treeSha256: treeHash.digest('hex'),
    files,
  }
}

async function calculateStagedFileSha256(filePath) {
  const content = await readFile(filePath)
  return createHash('sha256').update(content).digest('hex')
}

async function calculateFileSha256FromStream(filePath) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(filePath)) {
    hash.update(chunk)
  }
  return hash.digest('hex')
}

async function writeArchiveSha256Sidecar({ archiveSha256Path, archiveSha256, fileOperations }) {
  const temporaryDirectory = await fileOperations.mkdtemp(
    join(dirname(archiveSha256Path), `.${basename(archiveSha256Path)}-`),
  )
  const temporarySidecarPath = join(temporaryDirectory, basename(archiveSha256Path))

  try {
    await fileOperations.writeFile(
      temporarySidecarPath,
      `${archiveSha256}  ${basename(archiveSha256Path, '.sha256')}\n`,
    )
    await fileOperations.rename(temporarySidecarPath, archiveSha256Path)
  } finally {
    await fileOperations.rm(temporaryDirectory, { recursive: true, force: true })
  }
}

async function copyPath(repoRoot, stagingRoot, sourceRelativePath, targetRelativePath = sourceRelativePath) {
  const source = resolve(repoRoot, sourceRelativePath)
  const target = resolve(stagingRoot, targetRelativePath)
  await mkdir(dirname(target), { recursive: true })
  await cp(source, target, { recursive: true })
}

async function copyTextFileWithLf(
  repoRoot,
  stagingRoot,
  sourceRelativePath,
  targetRelativePath = sourceRelativePath,
) {
  const source = resolve(repoRoot, sourceRelativePath)
  const target = resolve(stagingRoot, targetRelativePath)
  const content = await readFile(source, 'utf8')
  await mkdir(dirname(target), { recursive: true })
  await writeFile(target, content.replace(/\r\n?/g, '\n'))
}

async function assertDeployablePathsExist(repoRoot) {
  for (const relativePath of deployablePaths) {
    await assertPathExists(resolve(repoRoot, relativePath), relativePath)
  }
  await assertPathExists(
    resolve(repoRoot, 'scripts/server/apply-server-update.sh'),
    'scripts/server/apply-server-update.sh',
  )
  await assertPathExists(
    resolve(repoRoot, edgeConfiguratorPath.source),
    edgeConfiguratorPath.source,
  )
  for (const gracefulPath of gracefulDeployPaths) {
    await assertPathExists(resolve(repoRoot, gracefulPath.source), gracefulPath.source)
  }
  for (const tool of migrationToolPaths) {
    await assertPathExists(resolve(repoRoot, tool.source), tool.source)
  }
}

async function assertPathExists(absolutePath, relativePath) {
  try {
    await stat(absolutePath)
  } catch (_error) {
    throw new Error(`Missing deployable path: ${relativePath}`)
  }
}

async function readGitInfo(repoRoot) {
  const [remote, branch, commit, shortSha, statusOutput, subject, author] = await Promise.all([
    readPreferredGitRemote(repoRoot),
    readGitValue(repoRoot, ['branch', '--show-current']),
    readGitValue(repoRoot, ['rev-parse', 'HEAD']),
    readGitValue(repoRoot, ['rev-parse', '--short', 'HEAD']),
    readGitValue(repoRoot, ['status', '--porcelain']),
    readGitValue(repoRoot, ['show', '-s', '--format=%s', 'HEAD']).catch(() => ''),
    readGitValue(repoRoot, ['show', '-s', '--format=%an', 'HEAD']).catch(() => ''),
  ])

  return {
    remote,
    branch,
    commit,
    shortSha,
    dirty: statusOutput.trim().length > 0,
    subject,
    author,
  }
}

async function readPreferredGitRemote(repoRoot) {
  for (const remoteName of ['gitea', 'origin']) {
    const remoteUrl = await readGitValue(repoRoot, ['remote', 'get-url', remoteName]).catch(() => '')
    if (remoteUrl) {
      return remoteUrl
    }
  }

  const upstreamRef = await readGitValue(
    repoRoot,
    ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'],
  ).catch(() => '')
  const upstreamRemoteName = upstreamRef.split('/')[0]
  if (!upstreamRemoteName) {
    return ''
  }

  return readGitValue(repoRoot, ['remote', 'get-url', upstreamRemoteName]).catch(() => '')
}

async function readGitValue(repoRoot, args) {
  const result = await runCommand('git', args, { cwd: repoRoot, capture: true })
  return result.stdout.trim()
}

async function runFrontendBuild(repoRoot, backendUrl) {
  const npmCli = resolveNpmCli()
  await runCommand(process.execPath, [npmCli, '--prefix', 'tms-frontend', 'run', 'build'], {
    cwd: repoRoot,
    env: {
      ...process.env,
      VITE_BACKEND_URL: backendUrl,
    },
  })
}

async function runIdentityJarBuild(repoRoot) {
  const executable = process.platform === 'win32' ? 'mvn.cmd' : 'mvn'
  const args = ['-B']
  const localRepository = process.env.TOS_MAVEN_REPO_LOCAL?.trim()
  if (localRepository) {
    args.push(`-Dmaven.repo.local=${resolve(repoRoot, localRepository)}`)
  }
  args.push('-DskipTests', 'package')
  await runCommand(executable, args, {
    cwd: resolve(repoRoot, 'tms-identity-service'),
    shell: process.platform === 'win32',
  })
}

function resolveNpmCli() {
  const npmExecPath = process.env.npm_execpath
  if (isNpmCli(npmExecPath)) {
    return npmExecPath
  }

  const bundledNpmCli = resolve(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js')
  if (isNpmCli(bundledNpmCli)) {
    return bundledNpmCli
  }

  throw new Error([
    'Unable to locate a real npm CLI.',
    'Expected process.env.npm_execpath or the current Node installation to provide npm/bin/npm-cli.js.',
    'Refusing to fall back to node_modules/.bin/npm because local npm shims can shadow the system npm.',
  ].join(' '))
}

function isNpmCli(candidate) {
  return Boolean(candidate && basename(candidate).toLowerCase() === 'npm-cli.js' && existsSync(candidate))
}

function runCommand(executable, args, options = {}) {
  const { cwd, env, shell = false, capture = false } = options

  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(executable, args, {
      cwd,
      env,
      shell,
      stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    })
    let stdout = ''
    let stderr = ''

    if (capture) {
      child.stdout.on('data', (chunk) => {
        stdout += chunk.toString()
      })
      child.stderr.on('data', (chunk) => {
        stderr += chunk.toString()
      })
    }

    child.on('error', rejectRun)
    child.on('close', (code, signal) => {
      if (signal) {
        rejectRun(new Error(`${executable} ${args.join(' ')} stopped by signal ${signal}`))
        return
      }

      if (code !== 0) {
        const detail = stderr.trim() ? `: ${stderr.trim()}` : ''
        rejectRun(new Error(`${executable} ${args.join(' ')} exited with code ${code}${detail}`))
        return
      }

      resolveRun({ stdout, stderr })
    })
  })
}

function formatShanghaiTimestamp(date) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(date)
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]))
  return `${values.year}${values.month}${values.day}${values.hour}${values.minute}${values.second}`
}

function formatShanghaiDate(date) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date)
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]))
  return `${values.year}-${values.month}-${values.day}`
}

function buildReleaseUpdateRecord({ version, releaseNotes, releaseManifest, gitInfo, now }) {
  if (releaseManifest) {
    return buildManifestReleaseUpdateRecord({
      version,
      releaseNotes: releaseManifest.releaseNotes || releaseNotes,
      releaseManifest,
      now,
    })
  }

  const subject = String(gitInfo.subject || '').trim()
  const title = subject || `Server deploy ${version}`
  const releaseDate = normalizeReleaseDate(releaseNotes.date) || formatShanghaiDate(now)

  return {
    recordKey: `git-${gitInfo.commit}`,
    version,
    releaseDate,
    category: 'improved',
    pageName: '服务器部署',
    pagePath: '/release-updates',
    title: title.slice(0, 255),
    description: subject
      ? buildReleaseUpdateDescription({ version, releaseNotes, gitInfo, subject })
      : `由服务器部署自动记录：${version} (${gitInfo.shortSha})。`,
    createdBy: `git:${String(gitInfo.author || 'deploy').trim() || 'deploy'}`,
  }
}

function buildManifestReleaseUpdateRecord({ version, releaseNotes, releaseManifest, now }) {
  const tag = String(releaseManifest.tag || `v${version}`).trim()
  const gitSha = String(releaseManifest.gitSha || '').trim()
  const channel = String(releaseManifest.channel || '').trim()
  const releaseDate = normalizeReleaseDate(releaseManifest.releaseDate)
    || normalizeReleaseDate(releaseNotes?.date)
    || formatShanghaiDate(now)
  const noteSummary = summarizeReleaseNotes(releaseNotes || {})
  const detailParts = [
    `Release ${tag}`,
    channel ? `Channel: ${channel}` : '',
    gitSha ? `Commit: ${gitSha}` : '',
    noteSummary ? `Release notes: ${noteSummary}` : `Version: ${version}`,
  ].filter(Boolean)

  return {
    recordKey: `release-${tag || version}`,
    version,
    releaseDate,
    category: 'improved',
    pageName: 'Version Release',
    pagePath: '/release-updates',
    title: `Release ${tag || version}`.slice(0, 255),
    description: `${detailParts.join('. ')}.`,
    createdBy: 'release:semantic-release',
  }
}

function buildReleaseAnnouncement({ version, releaseManifest }) {
  if (!releaseManifest?.announcement) {
    return null
  }

  const announcement = releaseManifest.announcement
  if (announcement.version && announcement.version !== version) {
    throw new Error(`releaseManifest.json announcement version mismatch: expected ${version}, got ${announcement.version}`)
  }

  const noticeId = String(announcement.noticeId || '').trim()
  if (!noticeId) {
    throw new Error('releaseManifest.json announcement.noticeId is required')
  }

  return {
    noticeId,
    version,
    releaseDate: normalizeReleaseDate(announcement.releaseDate)
      || normalizeReleaseDate(releaseManifest.releaseDate)
      || normalizeReleaseDate(releaseManifest.releaseNotes?.date),
    showPopup: Boolean(announcement.showPopup),
    level: String(announcement.level || 'maintenance').trim() || 'maintenance',
    title: String(announcement.title || '本次更新内容').trim() || '本次更新内容',
    groups: normalizeAnnouncementGroups(announcement.groups),
  }
}

function normalizeAnnouncementGroups(groups) {
  if (!Array.isArray(groups)) {
    return []
  }

  return groups
    .map((group) => {
      const title = String(group?.title || '').trim()
      const icon = String(group?.icon || '').trim()
      const items = normalizeAnnouncementItems(group?.items)
      if (!title || items.length === 0) {
        return null
      }
      return {
        title,
        icon: icon || 'sparkles',
        items,
      }
    })
    .filter(Boolean)
}

function normalizeAnnouncementItems(items) {
  if (!Array.isArray(items)) {
    return []
  }

  return items
    .map((item) => String(item || '').trim())
    .filter(Boolean)
}

function normalizeReleaseDate(value) {
  const date = String(value || '').trim()
  return /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : ''
}

function buildReleaseUpdateDescription({ version, releaseNotes, gitInfo, subject }) {
  const notes = summarizeReleaseNotes(releaseNotes)
  const noteText = notes ? `更新内容：${notes}` : `版本：${version}`
  return `由服务器部署自动记录：${subject}。${noteText}。Commit: ${gitInfo.shortSha}。`
}

function summarizeReleaseNotes(releaseNotes) {
  const moduleNotes = Array.isArray(releaseNotes.modules)
    ? releaseNotes.modules
      .flatMap((module) => summarizeReleaseNoteModule(module))
      .filter(Boolean)
    : []

  if (moduleNotes.length > 0) {
    return moduleNotes.slice(0, 3).join('；')
  }

  return ['added', 'improved', 'fixed']
    .flatMap((key) => {
      const items = releaseNotes[key]
      return Array.isArray(items) ? items : []
    })
    .map((item) => String(item || '').trim())
    .filter(Boolean)
    .slice(0, 3)
    .join('；')
}

function hasReleaseNotesContent(releaseNotes) {
  const legacyHasContent = ['added', 'improved', 'fixed'].some((key) => {
    const items = releaseNotes[key]
    return hasStringItems(items)
  })
  const modulesHasContent = Array.isArray(releaseNotes.modules)
    && releaseNotes.modules.some((module) => {
      return hasStringItems(module?.added)
        || hasStringItems(module?.improved)
        || hasStringItems(module?.fixed)
    })

  return legacyHasContent || modulesHasContent
}

function summarizeReleaseNoteModule(module) {
  const name = String(module?.name || '').trim()
  if (!name) {
    return []
  }

  return [
    ...summarizeReleaseNoteItems(module.added, name, '新增'),
    ...summarizeReleaseNoteItems(module.improved, name, '优化'),
    ...summarizeReleaseNoteItems(module.fixed, name, '修复'),
  ]
}

function summarizeReleaseNoteItems(items, moduleName, category) {
  if (!Array.isArray(items)) {
    return []
  }

  return items
    .map((item) => String(item || '').trim())
    .filter(Boolean)
    .map((item) => `${moduleName}：${category}：${item}`)
}

function hasStringItems(items) {
  return Array.isArray(items) && items.some((item) => typeof item === 'string' && item.trim())
}

async function readOptionalReleaseManifest(repoRoot, version) {
  const manifestPath = resolve(
    repoRoot,
    'tms-frontend',
    'src',
    'shared',
    'version',
    'releaseManifest.json',
  )

  try {
    const manifest = await readJson(manifestPath)
    if (!manifest || typeof manifest !== 'object') {
      throw new Error('releaseManifest.json must contain a JSON object')
    }
    if (manifest.version !== version) {
      throw new Error(`releaseManifest.json version mismatch: expected ${version}, got ${manifest.version}`)
    }
    if (manifest.releaseNotes?.version && manifest.releaseNotes.version !== version) {
      throw new Error(
        `releaseManifest.json releaseNotes version mismatch: expected ${version}, got ${manifest.releaseNotes.version}`,
      )
    }
    return manifest
  } catch (error) {
    if (error?.code === 'ENOENT') {
      return null
    }
    throw error
  }
}

async function readJson(filePath) {
  return JSON.parse(await readFile(filePath, 'utf8'))
}

async function writeJson(filePath, data) {
  await mkdir(dirname(filePath), { recursive: true })
  await writeFile(filePath, `${JSON.stringify(data, null, 2)}\n`)
}

function readCliOptions(argv) {
  const options = {
    dryRun: false,
    allowDirty: false,
    skipBuild: false,
  }

  for (const option of argv.slice(2)) {
    if (option === '--dry-run') {
      options.dryRun = true
    } else if (option === '--allow-dirty') {
      options.allowDirty = true
    } else if (option === '--skip-build') {
      options.skipBuild = true
    } else {
      throw new Error(`Unknown option "${option}"`)
    }
  }

  return options
}

async function main() {
  const options = readCliOptions(process.argv)
  const result = await createServerPackage(options)

  if (options.dryRun) {
    console.log(JSON.stringify(result, null, 2))
    return
  }

  console.log(`Server update package: ${result.archivePath}`)
}

const entrypoint = process.argv[1]
if (entrypoint && import.meta.url === pathToFileURL(entrypoint).href) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error)
    process.exit(1)
  })
}
