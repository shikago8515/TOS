import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve } from 'node:path'

export async function loadAutomationAppInstallDirs(repoRoot) {
  const appsRoot = join(repoRoot, 'tms-electron-app', 'automation-apps')
  const registryPath = join(appsRoot, 'registry.json')
  const registry = JSON.parse(await readFile(registryPath, 'utf8'))
  if (!Array.isArray(registry)) {
    throw new TypeError('Automation app registry must be an array.')
  }

  const directories = new Set()
  for (const entry of registry) {
    const appDir = String(entry?.appDir || '').trim()
    if (!appDir) throw new Error('Registered automation app is missing appDir.')
    const appRoot = resolve(appsRoot, appDir)
    const boundary = relative(appsRoot, appRoot)
    if (boundary.startsWith('..') || isAbsolute(boundary)) {
      throw new Error(`Automation appDir escapes registry root: ${appDir}`)
    }
    for (const filename of ['package.json', 'package-lock.json']) {
      if (!existsSync(join(appRoot, filename))) {
        throw new Error(`Registered automation app is missing ${filename}: ${appDir}`)
      }
    }
    directories.add(`tms-electron-app/automation-apps/${appDir}`)
  }

  return [...directories].sort((left, right) => left.localeCompare(right, 'en'))
}
