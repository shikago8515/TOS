import { randomBytes } from 'node:crypto'
import { chmod, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { spawnSync } from 'node:child_process'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const scriptDirectory = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(scriptDirectory, '..', '..')
const identityExamplePath = resolve(repoRoot, 'tms-identity-service', '.env.example')
const identityEnvironmentPath = resolve(repoRoot, 'tms-identity-service', '.env')

const generatedPrivateKeys = [
  'TOS_IDENTITY_DB_PASSWORD',
  'TOS_INSIGHT_DATASOURCE_PASSWORD',
  'TOS_IDENTITY_BOOTSTRAP_PASSWORD',
  'TOS_IDENTITY_GATEWAY_SECRET',
  'TOS_IDENTITY_HELPER_INTROSPECTION_SECRET',
  'TOS_IDENTITY_CLOUD_SSO_SECRET',
  'TOS_IDENTITY_NOTIFICATION_INGRESS_SECRET',
  'TOS_IDENTITY_MINIO_ACCESS_KEY',
  'TOS_IDENTITY_MINIO_SECRET_KEY',
  'TOS_IDENTITY_VERIFICATION_SECRET',
]

export function renderLocalIdentityEnvironment(exampleSource, privateValues) {
  let rendered = exampleSource
  for (const key of generatedPrivateKeys) {
    const value = String(privateValues[key] || '').trim()
    if (!value) throw new Error(`Missing generated private value: ${key}`)

    const linePattern = new RegExp(`^${key}=.*$`, 'm')
    if (!linePattern.test(rendered)) {
      throw new Error(`Identity environment example is missing: ${key}`)
    }
    rendered = rendered.replace(linePattern, () => `${key}=${value}`)
  }
  return rendered.endsWith('\n') ? rendered : `${rendered}\n`
}

export function createLocalIdentityPrivateValues() {
  const localPassword = () => `TosL_9${randomBytes(32).toString('base64url')}`
  const serviceSecret = (prefix) => `${prefix}_${randomBytes(32).toString('base64url')}`

  return {
    TOS_IDENTITY_DB_PASSWORD: localPassword(),
    TOS_INSIGHT_DATASOURCE_PASSWORD: localPassword(),
    TOS_IDENTITY_BOOTSTRAP_PASSWORD: localPassword(),
    TOS_IDENTITY_GATEWAY_SECRET: serviceSecret('gateway'),
    TOS_IDENTITY_HELPER_INTROSPECTION_SECRET: serviceSecret('helper-introspection'),
    TOS_IDENTITY_CLOUD_SSO_SECRET: serviceSecret('cloud'),
    TOS_IDENTITY_NOTIFICATION_INGRESS_SECRET: serviceSecret('notification'),
    TOS_IDENTITY_MINIO_ACCESS_KEY: `toslocal${randomBytes(10).toString('hex')}`,
    TOS_IDENTITY_MINIO_SECRET_KEY: serviceSecret('minio'),
    TOS_IDENTITY_VERIFICATION_SECRET: serviceSecret('verification'),
  }
}

export function backfillLocalIdentityPrivateValues(source, privateValues) {
  let rendered = source.endsWith('\n') ? source : `${source}\n`
  const added = []
  for (const key of generatedPrivateKeys) {
    if (new RegExp(`^${key}=`, 'm').test(rendered)) continue
    const value = String(privateValues[key] || '').trim()
    if (!value) throw new Error(`Missing generated private value: ${key}`)
    rendered += `${key}=${value}\n`
    added.push(key)
  }
  return { rendered, added }
}

async function main() {
  assertIdentityEnvironmentIsIgnored()
  if (await fileExists(identityEnvironmentPath)) {
    const existing = await readFile(identityEnvironmentPath, 'utf8')
    const backfill = backfillLocalIdentityPrivateValues(
      existing,
      createLocalIdentityPrivateValues(),
    )
    if (!backfill.added.length) {
      console.log('Local identity environment already exists; no changes were made.')
      return
    }
    await writePrivateEnvironmentAtomically(backfill.rendered)
    console.log(`Added ${backfill.added.length} missing private identity setting(s) without printing values.`)
    return
  }

  const exampleSource = await readFile(identityExamplePath, 'utf8')
  const rendered = renderLocalIdentityEnvironment(
    exampleSource,
    createLocalIdentityPrivateValues(),
  )
  await writePrivateEnvironmentAtomically(rendered)

  console.log('Created Git-ignored tms-identity-service/.env with distinct local-only secrets.')
  console.log('The bootstrap password is stored only in that file and was not printed.')
}

async function writePrivateEnvironmentAtomically(rendered) {
  const temporaryPath = `${identityEnvironmentPath}.${process.pid}.tmp`
  const backupPath = `${identityEnvironmentPath}.${process.pid}.bak`
  const replacingExisting = await fileExists(identityEnvironmentPath)
  try {
    await writeFile(temporaryPath, rendered, { encoding: 'utf8', mode: 0o600, flag: 'wx' })
    if (replacingExisting) await rename(identityEnvironmentPath, backupPath)
    await rename(temporaryPath, identityEnvironmentPath)
    await chmod(identityEnvironmentPath, 0o600)
    if (replacingExisting) await unlink(backupPath)
  } catch (error) {
    if (replacingExisting && await fileExists(backupPath) && !(await fileExists(identityEnvironmentPath))) {
      await rename(backupPath, identityEnvironmentPath)
    }
    throw error
  } finally {
    await unlink(temporaryPath).catch(() => {})
  }
}

function assertIdentityEnvironmentIsIgnored() {
  const result = spawnSync(
    'git',
    ['-C', repoRoot, 'check-ignore', '--quiet', '--', 'tms-identity-service/.env'],
    { stdio: 'ignore' },
  )
  if (result.status !== 0) {
    throw new Error('Refusing to create tms-identity-service/.env because Git does not ignore it.')
  }
}

async function fileExists(path) {
  try {
    await readFile(path)
    return true
  } catch (error) {
    if (error?.code === 'ENOENT') return false
    throw error
  }
}

const invokedPath = process.argv[1] ? resolve(process.argv[1]) : ''
if (invokedPath === fileURLToPath(import.meta.url)) {
  await main()
}
