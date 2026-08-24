import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { test } from 'node:test'

const repoRoot = resolve(import.meta.dirname, '..', '..')
const giteaWorkflowPath = resolve(repoRoot, '.gitea', 'workflows', 'tos-check.yml')
const gitcodeWorkflowPath = resolve(repoRoot, '.gitcode', 'workflows', 'tos-check.yml')
const installCiDepsPath = resolve(repoRoot, 'scripts', 'engineering', 'install-ci-deps.mjs')

function resolveBashCommand() {
  if (process.platform !== 'win32') {
    return 'bash'
  }

  for (const pathEntry of (process.env.PATH ?? '').split(';').filter(Boolean)) {
    if (!['bin', 'cmd'].includes(basename(pathEntry).toLowerCase())) {
      continue
    }
    const gitBash = join(resolve(pathEntry, '..'), 'bin', 'bash.exe')
    if (existsSync(gitBash)) {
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

function toBashPath(filePath) {
  if (process.platform !== 'win32') {
    return filePath
  }
  const normalized = filePath.replaceAll('\\', '/')
  const drivePath = normalized.match(/^([A-Za-z]):\/(.*)$/)
  assert(drivePath, `Cannot convert Windows path for Bash fixture: ${filePath}`)
  return `/${drivePath[1].toLowerCase()}/${drivePath[2]}`
}

function extractWorkflowStepScript(workflow, stepName) {
  const escapedStepName = stepName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = workflow.match(
    new RegExp(`^ {6}- name: ${escapedStepName}\\r?\\n {8}run: \\|\\r?\\n([\\s\\S]*?)(?=^ {6}- name:|(?![\\s\\S]))`, 'm'),
  )
  assert(match, `Workflow step was not found: ${stepName}`)
  return match[1].replace(/^ {10}/gm, '')
}

function writeExecutable(path, source) {
  writeFileSync(path, source, { encoding: 'utf8', mode: 0o755 })
  chmodSync(path, 0o755)
}

test('release workflow is owned by Gitea Actions only', () => {
  assert.equal(existsSync(gitcodeWorkflowPath), false, 'old GitCode workflow must be removed')
  assert.equal(existsSync(giteaWorkflowPath), true, 'Gitea workflow must exist')

  const workflow = readFileSync(giteaWorkflowPath, 'utf8')
  assert.doesNotMatch(workflow, /GitCode|GITCODE|gitcode\.com/)
  assert.match(workflow, /\$\{\{\s*secrets\.GITEA_TOKEN\s*\}\}/)
  assert.match(workflow, /push:\s*\n\s*branches:\s*\n\s*-\s*main/)
  assert.doesNotMatch(workflow, /-\s*['"]?codex\/\*\*['"]?/)
  assert.match(workflow, /pull_request:\s*\n\s*branches:\s*\n\s*-\s*main/)
  assert.match(workflow, /refs\/heads\/main/)
  assert.match(workflow, /npm run check/)
  assert.match(workflow, /npm run release -- --no-ci/)
  assert.match(workflow, /ELECTRON_SKIP_BINARY_DOWNLOAD:\s*['"]1['"]/)
  assert.match(workflow, /git fetch --depth 1 "\$auth_repo_url" "\$GITEA_REF" \|\| true/)
  assert.match(workflow, /http\.\$\{repo_url\}\.extraHeader/)
  assert.match(workflow, /Authorization: Basic \$basic_auth/)
  assert.match(workflow, /git config --local --unset-all "http\.\$\{repo_url\}\.extraHeader"/)
  assert.match(workflow, /GIT_TERMINAL_PROMPT=0/)
  assert.match(workflow, /git remote set-url origin "\$repo_url"/)
  assert.match(workflow, /git rev-parse --is-shallow-repository/)
  assert.match(workflow, /git fetch --unshallow origin main --tags --prune/)
  assert.doesNotMatch(workflow, /git push origin HEAD:stable/)
  assert.match(workflow, /git tag -l 'v\*-portable\*'/)
  assert.match(workflow, /git tag -d "\$legacy_tag"/)
  assert.doesNotMatch(workflow, /git remote set-url origin "\$auth_repo_url"/)
  assert.doesNotMatch(workflow, /GIT_ASKPASS/)
  assert.match(workflow, /apk add --no-cache nodejs npm python3 py3-pip py3-virtualenv zip unzip lsof/)
  assert.match(workflow, /apt-get install -y nodejs python3 python3-pip python3-venv zip unzip lsof/)
  assert.match(workflow, /apk add --no-cache openjdk21-jdk maven/)
  assert.match(workflow, /apt-get install -y openjdk-21-jdk maven/)
  assert.match(workflow, /(?:dnf|yum) install -y java-21-openjdk-devel maven/)
  assert.match(workflow, /mvn -version/)
  assert.match(workflow, /python3 -m venv \.venv/)
  assert.match(workflow, /export PYTHON="\$PWD\/\.venv\/bin\/python"/)
  assert.match(workflow, /export PATH="\$PWD\/\.venv\/bin:\$PATH"/)
  assert.doesNotMatch(workflow, /PYTHON=python3 npm run check/)
  assert.doesNotMatch(workflow, /nodejs\.org\/dist/)
})

test('Alpine CI skips only optional OCR runtime dependencies', () => {
  const workflow = readFileSync(giteaWorkflowPath, 'utf8')
  const installer = readFileSync(installCiDepsPath, 'utf8')

  assert.match(workflow, /export TOS_CI_SKIP_OPTIONAL_OCR_RUNTIME=1/)
  assert.match(installer, /TOS_CI_SKIP_OPTIONAL_OCR_RUNTIME/)
  assert.match(installer, /onnxruntime/)
  assert.match(installer, /rapidocr/)
})

test('APT CI installation does not request the conflicting standalone npm package', (context) => {
  const bashCommand = resolveBashCommand()
  if (!bashCommand) {
    context.skip('A Bash runtime is required for the workflow behavior fixture')
    return
  }

  const fixtureRoot = mkdtempSync(join(tmpdir(), 'tos-gitea-workflow-'))
  try {
    const stubBin = join(fixtureRoot, 'bin')
    mkdirSync(stubBin)
    mkdirSync(join(fixtureRoot, 'repo_workspace'))

    writeExecutable(join(stubBin, 'apt-get'), `#!/usr/bin/env bash
if [ "\${1:-}" = update ]; then
  exit 0
fi
has_nodejs=0
has_npm=0
for argument in "$@"; do
  [ "$argument" = nodejs ] && has_nodejs=1
  [ "$argument" = npm ] && has_npm=1
done
if [ "$has_nodejs" = 1 ] && [ "$has_npm" = 1 ]; then
  echo "NodeSource nodejs conflicts with the standalone npm package." >&2
  exit 100
fi
exit 0
`)
    writeExecutable(join(stubBin, 'python3'), `#!/usr/bin/env bash
if [ "\${1:-}" = -m ] && [ "\${2:-}" = venv ]; then
  mkdir -p "$3/bin"
  printf '#!/usr/bin/env bash\\nexit 0\\n' >"$3/bin/python"
  chmod +x "$3/bin/python"
fi
exit 0
`)
    for (const command of ['node', 'npm', 'java', 'mvn']) {
      writeExecutable(join(stubBin, command), '#!/usr/bin/env bash\nexit 0\n')
    }

    const workflow = readFileSync(giteaWorkflowPath, 'utf8')
    const installScript = extractWorkflowStepScript(workflow, 'Install Node.js and dependencies')
    const result = spawnSync(bashCommand, ['-e', '-c', installScript], {
      cwd: fixtureRoot,
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${toBashPath(stubBin)}:${process.platform === 'win32' ? '/usr/bin:/bin' : process.env.PATH}`,
      },
    })

    assert.equal(result.status, 0, result.stderr)
  } finally {
    rmSync(fixtureRoot, { recursive: true, force: true })
  }
})
