import { readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

export function discoverLocalScriptTests(repoRoot) {
  const directory = join(repoRoot, 'scripts', 'local')
  assertRequiredDirectory(directory)

  return readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.test\.(?:js|mjs)$/.test(entry.name))
    .map((entry) => relative(repoRoot, join(directory, entry.name)))
    .sort((left, right) => left.localeCompare(right, 'en'))
}

function assertRequiredDirectory(directory) {
  let stats
  try {
    stats = statSync(directory)
  } catch (error) {
    if (error?.code === 'ENOENT') {
      throw new Error(`Required local scripts test directory is missing: ${directory}`)
    }
    throw error
  }

  if (!stats.isDirectory()) {
    throw new Error(`Required local scripts test path is not a directory: ${directory}`)
  }
}
