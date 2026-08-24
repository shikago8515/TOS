import { readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

export function discoverRunObserverTests(repoRoot) {
  const directory = join(repoRoot, 'run-observer', 'tests')
  assertRequiredDirectory(directory)

  const testFiles = readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isFile() && /^test.*\.py$/.test(entry.name))
    .map((entry) => relative(repoRoot, join(directory, entry.name)))
    .sort((left, right) => left.localeCompare(right, 'en'))

  if (testFiles.length === 0) {
    throw new Error('No Run Observer tests found under run-observer/tests/.')
  }

  return testFiles
}

function assertRequiredDirectory(directory) {
  let stats
  try {
    stats = statSync(directory)
  } catch (error) {
    if (error?.code === 'ENOENT') {
      throw new Error(`Required Run Observer test directory is missing: ${directory}`)
    }
    throw error
  }

  if (!stats.isDirectory()) {
    throw new Error(`Required Run Observer test path is not a directory: ${directory}`)
  }
}
