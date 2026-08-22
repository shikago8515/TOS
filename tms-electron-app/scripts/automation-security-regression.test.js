const assert = require('assert')
const fs = require('fs')
const path = require('path')
const test = require('node:test')

const appRoot = path.resolve(__dirname, '..')

function readSource(relativePath) {
  return fs.readFileSync(path.join(appRoot, relativePath), 'utf8')
}

function readFunction(source, functionName, nextFunctionName) {
  const start = source.indexOf(`function ${functionName}`)
  assert.notEqual(start, -1, `missing ${functionName}`)
  const end = source.indexOf(`\nfunction ${nextFunctionName}`, start)
  assert.notEqual(end, -1, `missing function after ${functionName}`)
  return source.slice(start, end)
}

function readAsyncFunction(source, functionName, nextFunctionName) {
  const start = source.indexOf(`async function ${functionName}`)
  assert.notEqual(start, -1, `missing ${functionName}`)
  const end = source.indexOf(`\nasync function ${nextFunctionName}`, start)
  assert.notEqual(end, -1, `missing function after ${functionName}`)
  return source.slice(start, end)
}

test('automation launcher accepts page manifest URLs only through the trusted TOS allowlist', () => {
  const source = readSource('automation-launcher/server.js')
  const coreSource = readSource('automation-launcher/core.js')

  assert.match(source, /requestBody\.automationModuleManifestUrl/)
  assert.match(source, /resolveTrustedAutomationModuleManifestUrl\(requestedManifestUrl\)/)
  assert.match(source, /UNTRUSTED_AUTOMATION_MODULE_MANIFEST_URL/)
  assert.match(coreSource, /TRUSTED_AUTOMATION_MODULE_MANIFEST_ORIGINS/)
  assert.match(coreSource, /http:\/\/218\.240\.184\.58/)
  assert.match(coreSource, /AUTOMATION_MODULE_MANIFEST_PATH/)
  assert.doesNotMatch(
    source,
    /searchParams\.get\(['"](?:automationModuleManifestUrl|manifestUrl)['"]\)/,
  )
})

test('local schedule APIs reject untrusted web origins and store credentials through DPAPI', () => {
  const source = readSource('automation-launcher/server.js')
  const schedulerSource = readSource('automation-launcher/local-scheduler.js')
  const evidenceSource = readSource('automation-launcher/run-observer-evidence.js')

  assert.match(source, /requestUrl\.pathname === '\/api\/schedules'/)
  assert.match(source, /runObserverEvidence\.isTrustedOrigin\(req\.headers\.origin\)/)
  assert.match(source, /SCHEDULE_ORIGIN_DENIED/)
  assert.match(evidenceSource, /http:\/\/218\.240\.184\.58/)
  assert.match(evidenceSource, /http:\/\/172\.16\.8\.13/)
  assert.match(schedulerSource, /Add-Type -AssemblyName System\.Security/)
  assert.match(schedulerSource, /System\.Security\.Cryptography\.ProtectedData\]::Protect/)
  assert.match(schedulerSource, /System\.Security\.Cryptography\.DataProtectionScope\]::CurrentUser/)
  assert.doesNotMatch(schedulerSource, /credentialCiphertext:\s*JSON\.stringify/)
})

test('Electron renderer manifest override is validated by the main process allowlist', () => {
  const mainSource = readSource('main-simple.js')
  const preloadSource = readSource('preload.js')
  const launchFunction = readFunction(
    mainSource,
    'launchCoreAutomationApp',
    'stopCoreAutomationApp',
  )

  assert.match(launchFunction, /resolveTrustedAutomationModuleManifestUrl/)
  assert.match(launchFunction, /UNTRUSTED_AUTOMATION_MODULE_MANIFEST_URL/)
  assert.match(launchFunction, /forceUpdate:\s*Boolean\(launchOptions\.forceUpdate\)/)
  assert.match(launchFunction, /launchOptions\.automationModuleManifestUrl/)
  assert.match(
    preloadSource,
    /automationModuleManifestUrl:\s*options && typeof options === ['"]object['"]/,
  )
  assert.match(
    preloadSource,
    /forceUpdate:\s*Boolean\(options && typeof options === ['"]object['"] && options\.forceUpdate\)/,
  )
})

test('automation executors default to loopback while preserving environment overrides', () => {
  const executors = [
    'automation-apps/shipping-automation-demo',
    'automation-apps/dispatch-automation',
    'automation-apps/microsoft-login-n8n-demo',
  ]

  for (const executorDir of executors) {
    const config = JSON.parse(readSource(`${executorDir}/executor.config.json`))
    const serverSource = readSource(`${executorDir}/server.mjs`)

    assert.equal(config.host, '127.0.0.1', `${executorDir} config must use loopback`)
    assert.match(
      serverSource,
      /host:\s*String\(process\.env\.TMS_PLAYWRIGHT_HOST \|\| merged\.host \|\| "127\.0\.0\.1"\)/,
      `${executorDir} must allow an explicit host override before the loopback fallback`,
    )
  }
})

test('Infor Nexus health payloads whitelist active-run fields and DOM fallbacks click once', () => {
  const serverPaths = [
    'automation-apps/shipping-automation-demo/server.mjs',
    'automation-apps/dispatch-automation/server.mjs',
  ]
  const forbiddenActiveRunKeys = ['requestBody', 'password', 'token', 'fileBase64']

  for (const serverPath of serverPaths) {
    const source = readSource(serverPath)
    const redactionFunction = readFunction(
      source,
      'redactSensitiveActiveRunValue',
      'toPublicActiveRun',
    )
    const publicRunFunction = readFunction(source, 'toPublicActiveRun', 'buildHealthPayload')
    const dialogClickFunction = readAsyncFunction(source, 'clickDialogButton', 'forceClickLocator')
    const forceClickFunction = readAsyncFunction(source, 'forceClickLocator', 'hasVisibleWindowText')

    assert.match(
      source,
      /Array\.from\(activeRuns\.values\(\)\)\.map\(toPublicActiveRun\)/,
      `${serverPath} health payload must map every active run through the whitelist`,
    )
    for (const forbiddenKey of forbiddenActiveRunKeys) {
      assert.doesNotMatch(
        publicRunFunction,
        new RegExp(`['"]${forbiddenKey}['"]`),
        `${serverPath} public active-run whitelist must exclude ${forbiddenKey}`,
      )
    }
    assert.match(redactionFunction, /requestbody\|password\|token\|filebase64/i)
    assert.match(publicRunFunction, /redactSensitiveActiveRunValue\(run\[key\]\)/)
    assert.match(dialogClickFunction, /noWaitAfter:\s*true/)
    assert.match(dialogClickFunction, /let clickDispatched = false/)
    assert.match(dialogClickFunction, /if \(clickDispatched\) \{\s*throw lastError;/)
    assert.match(forceClickFunction, /noWaitAfter:\s*true/)

    const domClickDispatchCount = (
      forceClickFunction.match(/dispatchEvent\(new MouseEvent\("click"/g) || []
    ).length
    assert.equal(domClickDispatchCount, 1, `${serverPath} DOM fallback must dispatch one click`)
    assert.doesNotMatch(forceClickFunction, /node\.click\s*\(/)

    const dialogDomClickDispatchCount = (
      dialogClickFunction.match(/dispatchEvent\(new MouseEvent\("click"/g) || []
    ).length
    assert.equal(
      dialogDomClickDispatchCount,
      1,
      `${serverPath} dialog DOM fallback must dispatch one click`,
    )
    assert.doesNotMatch(dialogClickFunction, /node\.click\s*\(/)
  }
})
