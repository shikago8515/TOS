import { readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

const SEARCH_ROOTS = ['scripts', 'automation-apps']
const EXCLUDED_DIRECTORIES = new Set([
  '.npm-cache',
  'browser-sessions',
  'build',
  'cache',
  'dist',
  'logs',
  'node_modules',
  'out',
  'playwright-user-data',
  'release',
  'run-artifacts',
  'runs',
  'uploads',
])

export function discoverElectronTests(electronRoot) {
  const files = []
  for (const searchRoot of SEARCH_ROOTS) {
    const searchDirectory = join(electronRoot, searchRoot)
    assertRequiredDirectory(searchDirectory)
    walk(searchDirectory, files)
  }
  return files
    .map((filePath) => relative(electronRoot, filePath))
    .sort((left, right) => left.localeCompare(right, 'en'))
}

function assertRequiredDirectory(directory) {
  let stats
  try {
    stats = statSync(directory)
  } catch (error) {
    if (error?.code === 'ENOENT') {
      throw new Error(`Required Electron test directory is missing: ${directory}`)
    }
    throw error
  }

  if (!stats.isDirectory()) {
    throw new Error(`Required Electron test path is not a directory: ${directory}`)
  }
}

function walk(directory, files) {
  const entries = readdirSync(directory, { withFileTypes: true })

  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (!EXCLUDED_DIRECTORIES.has(entry.name)) {
        walk(join(directory, entry.name), files)
      }
      continue
    }
    if (entry.isFile() && /\.test\.(?:js|mjs)$/.test(entry.name)) {
      files.push(join(directory, entry.name))
    }
  }
}
