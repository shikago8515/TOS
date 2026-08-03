import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const scriptDir = dirname(fileURLToPath(import.meta.url))
const defaultSecretsDir = resolve(scriptDir, 'secrets')
const secretsDir = parseSecretsDir(process.argv.slice(2)) ?? defaultSecretsDir

ensureMinioSecrets(secretsDir)

function ensureMinioSecrets(targetDir) {
  mkdirSync(targetDir, { recursive: true })
  ensureSecretFile(resolve(targetDir, 'minio-root-user'), () => 'tosdev\n')
  ensureSecretFile(resolve(targetDir, 'minio-root-password'), () => `${randomBytes(32).toString('base64url')}\n`)
}

function ensureSecretFile(targetPath, createValue) {
  if (existsSync(targetPath) && readFileSync(targetPath, 'utf8').trim()) {
    return
  }

  writeFileSync(targetPath, createValue(), { encoding: 'utf8', mode: 0o600 })
}

function parseSecretsDir(args) {
  const targetIndex = args.indexOf('--secrets-dir')
  if (targetIndex === -1) {
    return null
  }

  const targetPath = args[targetIndex + 1]
  if (!targetPath) {
    throw new Error('--secrets-dir requires a directory path')
  }

  return resolve(targetPath)
}
