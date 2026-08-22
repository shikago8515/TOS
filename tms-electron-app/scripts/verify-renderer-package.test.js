const assert = require('assert')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')

const {
  collectMissingRendererExternalResources,
  collectPackagedAppHygieneIssues,
} = require('./verify-renderer-package')

test('packaged app hygiene allows normal renderer assets', () => {
  const issues = collectPackagedAppHygieneIssues(__dirname, [
    'dist-frontend/index.html',
    'dist-frontend/assets/index.js',
    'dist-frontend/assets/index.css',
    'main-simple.js',
    'preload.js',
  ])

  assert.deepEqual(issues, [])
})

test('packaged app hygiene rejects generated package outputs and duplicate resources', () => {
  const issues = collectPackagedAppHygieneIssues(__dirname, [
    'dist-frontend/index.html',
    'dist-next-test/win-unpacked/TOS.exe',
    'dist-next-test/win-unpacked/resources/app.asar',
    'backend-runtime/tos-backend/tos-backend.exe',
    'automation-launcher/server.js',
  ])

  assert(issues.some((issue) => issue.includes('generated dist output leaked into app.asar')))
  assert(issues.some((issue) => issue.includes('nested win-unpacked output leaked into app.asar')))
  assert(issues.some((issue) => issue.includes('nested app.asar leaked into app.asar')))
  assert(issues.some((issue) => issue.includes('extraResources content was also packed into app.asar')))
})

test('renderer package requires endpoint and Run Observer helpers outside app.asar', (t) => {
  const appOutDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tos-renderer-verify-'))
  t.after(() => fs.rmSync(appOutDir, { recursive: true, force: true }))

  assert.deepEqual(collectMissingRendererExternalResources(appOutDir), [
    'resources/tos-endpoints.example.json',
    'resources/run-observer-sdk/diagnostic-collector.mjs',
    'resources/run-observer-helper/index.mjs',
    'resources/run-observer-helper/registry.mjs',
    'resources/run-observer-helper/collector.mjs',
    'resources/run-observer-helper/outbox.mjs',
    'resources/run-observer-helper/transport.mjs',
    'resources/run-observer-helper/poller.mjs',
  ])

  for (const relativePath of collectMissingRendererExternalResources(appOutDir)) {
    const resourcePath = path.join(appOutDir, relativePath)
    fs.mkdirSync(path.dirname(resourcePath), { recursive: true })
    fs.writeFileSync(resourcePath, '{}', 'utf8')
  }
  assert.deepEqual(collectMissingRendererExternalResources(appOutDir), [])
})
