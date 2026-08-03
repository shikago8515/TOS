import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const scriptDir = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(scriptDir, '..', '..')
const devcontainerDir = resolve(repoRoot, '.devcontainer')

test('devcontainer keeps MinIO out of the app image build path', () => {
  const config = parseJsonc(readFileSync(resolve(devcontainerDir, 'devcontainer.json'), 'utf8'))
  const dockerfile = readFileSync(resolve(devcontainerDir, 'Dockerfile'), 'utf8')
  const compose = readFileSync(resolve(devcontainerDir, 'docker-compose.yml'), 'utf8')
  const gitignore = readFileSync(resolve(devcontainerDir, '.gitignore'), 'utf8')
  const lock = JSON.parse(readFileSync(resolve(devcontainerDir, 'devcontainer-lock.json'), 'utf8'))

  assert.equal(config.dockerComposeFile, 'docker-compose.yml')
  assert.equal(config.service, 'app')
  assert.equal(config.workspaceFolder, '/workspace')
  assert.equal(config.initializeCommand, 'node .devcontainer/init-minio-env.mjs')
  assert.deepEqual(config.features ?? {}, {})
  assert.doesNotMatch(JSON.stringify(config), /\/usr\/local\/bin\/minio|MINIO_ROOT_PASSWORD=minioadmin/)

  assert.doesNotMatch(dockerfile, /github\.com\/minio|minio\.linux-amd64|\/usr\/local\/bin\/minio/)
  assert.match(dockerfile, /mirrors\.tuna\.tsinghua\.edu\.cn/)
  assert.match(dockerfile, /default-mysql-client/)
  assert.match(compose, /image:\s*quay\.io\/minio\/minio:RELEASE\.2025-09-07T16-13-09Z/)
  assert.match(compose, /TOS_MINIO_ENDPOINT:\s*http:\/\/minio:9000/)
  assert.match(compose, /TOS_MINIO_ACCESS_KEY_FILE:\s*\/run\/secrets\/minio_root_user/)
  assert.match(compose, /TOS_MINIO_SECRET_KEY_FILE:\s*\/run\/secrets\/minio_root_password/)
  assert.match(compose, /MINIO_ROOT_USER_FILE:\s*\/run\/secrets\/minio_root_user/)
  assert.match(compose, /MINIO_ROOT_PASSWORD_FILE:\s*\/run\/secrets\/minio_root_password/)
  assert.match(compose, /file:\s*\.\/secrets\/minio-root-password/)
  assert.doesNotMatch(compose, /TOS_MINIO_SECRET_KEY:\s*\$\{|TOS_DEVCONTAINER_MINIO_ROOT_PASSWORD/)
  assert.match(gitignore, /^secrets\/$/m)
  assert.match(gitignore, /^\.env$/m)
  assert.deepEqual(lock.features, {})
  assert.equal(existsSync(resolve(repoRoot, '.github', 'dependabot.yml')), false)
})

test('devcontainer MinIO initializer creates and preserves local secret files', () => {
  const tempDir = mkdtempSync(join(tmpdir(), 'tos-devcontainer-env-'))
  const secretsDir = resolve(tempDir, 'secrets')
  const userPath = resolve(secretsDir, 'minio-root-user')
  const passwordPath = resolve(secretsDir, 'minio-root-password')

  try {
    const createResult = spawnSync(process.execPath, [
      resolve(devcontainerDir, 'init-minio-env.mjs'),
      '--secrets-dir',
      secretsDir,
    ], {
      cwd: repoRoot,
      encoding: 'utf8',
    })

    assert.equal(createResult.status, 0, createResult.stderr)

    assert.equal(readFileSync(userPath, 'utf8'), 'tosdev\n')
    const password = readFileSync(passwordPath, 'utf8').trim()
    assert.ok(password.length >= 32)

    const preserveResult = spawnSync(process.execPath, [
      resolve(devcontainerDir, 'init-minio-env.mjs'),
      '--secrets-dir',
      secretsDir,
    ], {
      cwd: repoRoot,
      encoding: 'utf8',
    })

    assert.equal(preserveResult.status, 0, preserveResult.stderr)
    assert.equal(readFileSync(userPath, 'utf8'), 'tosdev\n')
    assert.equal(readFileSync(passwordPath, 'utf8').trim(), password)
  } finally {
    rmSync(tempDir, { recursive: true, force: true })
  }
})

function parseJsonc(value) {
  const withoutLineComments = value
    .split(/\r?\n/)
    .filter((line) => !line.trimStart().startsWith('//'))
    .join('\n')

  return JSON.parse(withoutLineComments)
}
