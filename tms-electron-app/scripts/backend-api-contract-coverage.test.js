const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')

const { requiredBackendOpenapiPaths } = require('../backend-compatibility')

const repoRoot = path.resolve(__dirname, '..', '..')
const frontendRoot = path.join(repoRoot, 'tms-frontend', 'src')
const fastApiSourceRoots = [
  path.join(frontendRoot, 'pages'),
  path.join(frontendRoot, 'shared'),
]
const excludedFrontendPathParts = [
  // Profile requests are served by the Java identity control plane and use the
  // dedicated identity IPC transport, not the FastAPI desktop backend.
  `${path.sep}profile${path.sep}`,
  `${path.sep}web-automation${path.sep}`,
  `${path.sep}shipping-automation${path.sep}`,
  `${path.sep}shipping-automation-2${path.sep}`,
  `${path.sep}adidas-materials${path.sep}`,
]

function listFrontendSources(directory) {
  const entries = fs.readdirSync(directory, { withFileTypes: true })
  return entries.flatMap((entry) => {
    const fullPath = path.join(directory, entry.name)
    if (entry.isDirectory()) {
      return listFrontendSources(fullPath)
    }
    if (!/\.(ts|vue|html)$/.test(entry.name) || /\.test\.ts$/.test(entry.name)) {
      return []
    }
    if (excludedFrontendPathParts.some((part) => fullPath.includes(part))) {
      return []
    }
    return [fullPath]
  })
}

function extractFrontendFastApiPaths(source, filePath) {
  const paths = new Set()
  const literalPatterns = [
    /path:\s*'([^']+)'/g,
    /postForm\('([^']+)'/g,
    /fetch\(api\('([^']+)'/g,
  ]

  for (const pattern of literalPatterns) {
    for (const match of source.matchAll(pattern)) {
      const routePath = match[1]
      if (routePath.startsWith('/api/')) {
        paths.add(normalizeContractPath(routePath))
      }
    }
  }

  for (const match of source.matchAll(/buildBackendDownloadUrl\(\s*`([^`]+)`/g)) {
    const routePath = match[1]
      .replace(/\$\{encodeURIComponent\(filename\)\}/g, '{filename}')
      .replace(/\$\{encodeURIComponent\(jobId\)\}/g, '{job_id}')
      .replace(/\$\{encodeURIComponent\(job_id\)\}/g, '{job_id}')
    if (routePath.startsWith('/api/')) {
      paths.add(normalizeContractPath(routePath))
    }
  }

  return paths
}

function normalizeContractPath(routePath) {
  return routePath.split(/[?#]/, 1)[0]
}

test('desktop backend API contract covers frontend FastAPI paths', () => {
  const contractPaths = new Set(requiredBackendOpenapiPaths)
  const frontendPaths = new Set()

  for (const sourceRoot of fastApiSourceRoots) {
    for (const filePath of listFrontendSources(sourceRoot)) {
      const source = fs.readFileSync(filePath, 'utf8')
      for (const routePath of extractFrontendFastApiPaths(source, filePath)) {
        frontendPaths.add(routePath)
      }
    }
  }

  const missingPaths = Array.from(frontendPaths)
    .filter((routePath) => !contractPaths.has(routePath))
    .sort()

  assert.deepEqual(missingPaths, [])
})
