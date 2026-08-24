const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')

test('automation module packages exclude nested pnpm publish artifacts', () => {
  const source = fs.readFileSync(
    path.join(__dirname, 'build-automation-module-packages.js'),
    'utf8',
  )

  assert.match(
    source,
    /return \[\s*'node_modules',\s*'\.pnpm',/,
    'nested .pnpm trees can exceed the helper Expand-Archive path limit',
  )
})

test('Windows module packaging avoids PowerShell compression and staging-copy file locks', () => {
  const source = fs.readFileSync(
    path.join(__dirname, 'build-automation-module-packages.js'),
    'utf8',
  )

  assert.doesNotMatch(source, /powershell\.exe|Compress-Archive|ExecutionPolicy/)
  assert.match(source, /createZipFromDirectory\(sourceDir, zipPath, copyOptions\)/)
  assert.match(source, /'tar\.exe'/)
  assert.match(source, /for \(let attempt = 1; attempt <= 6; attempt \+= 1\)/)
})

test('bundled runtime dependencies are verified before and after archiving', () => {
  const source = fs.readFileSync(
    path.join(__dirname, 'build-automation-module-packages.js'),
    'utf8',
  )

  assert.match(source, /validateBundledRuntimeDependencies\(app, sourceDir\)/)
  assert.match(source, /validatePackagedRuntimeDependencies\(app, sourceDir, zipPath\)/)
  assert.match(source, /zip omitted bundled runtime dependencies/)
})

test('hot-update executors keep shared browser runtime inside each module package', () => {
  const appIds = ['shipping-automation-demo', 'microsoft-login-n8n-demo']
  const sharedFiles = [
    'active-run-browser-session.mjs',
    'browser-mode.mjs',
    'browser-run-context.mjs',
    'browser-session-factory.mjs',
    'embedded-browser-client.mjs',
    'run-queue.mjs',
  ]

  for (const appId of appIds) {
    for (const filename of sharedFiles) {
      const source = fs.readFileSync(
        path.join(__dirname, '..', 'automation-apps', appId, 'shared', filename),
        'utf8',
      )
      assert.doesNotMatch(
        source,
        /playwright-console\/lib\/browser/,
        `${appId}/${filename} must not import a sibling app that is absent from its hot-update zip`,
      )
      assert.ok(source.length > 100, `${appId}/${filename} must contain its module-local implementation`)
    }
  }
})

test('browser automation hot modules carry their own browser and workbook runtimes', () => {
  const registry = JSON.parse(fs.readFileSync(
    path.join(__dirname, '..', 'automation-apps', 'registry.json'),
    'utf8',
  ))
  const appExpectations = [
    { id: 'microsoft-login-n8n-demo', exceljs: true },
    { id: 'shipping-automation-demo', exceljs: true },
    { id: 'dispatch-automation', exceljs: false },
  ]

  for (const expectation of appExpectations) {
    const app = registry.find((item) => item.id === expectation.id)
    const packageJson = JSON.parse(fs.readFileSync(
      path.join(__dirname, '..', 'automation-apps', expectation.id, 'package.json'),
      'utf8',
    ))
    const serverSource = fs.readFileSync(
      path.join(__dirname, '..', 'automation-apps', expectation.id, 'server.mjs'),
      'utf8',
    )

    assert.equal(app.includeNodeModules, true, expectation.id)
    assert.equal(packageJson.dependencies.playwright, '1.60.0', expectation.id)
    assert.equal(packageJson.dependencies.xlsx, '0.18.5', expectation.id)
    if (expectation.exceljs) {
      assert.equal(packageJson.dependencies.exceljs, '4.4.0', expectation.id)
    }
    assert.match(serverSource, /requireLocal\(packageName\)/, expectation.id)
    assert.match(serverSource, /requireShared\(packageName\)/, expectation.id)
  }
})
