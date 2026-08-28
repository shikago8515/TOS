const assert = require('assert')
const fs = require('fs')
const path = require('path')
const test = require('node:test')

const scriptsDir = __dirname

const helperInstallerScripts = [
  'build-automation-helper-installer.ps1',
  'build-automation-helper-nsis-installer.ps1',
]

test('automation helper launcher uses reachable public update endpoints by default', () => {
  const serverSource = fs.readFileSync(
    path.join(__dirname, '..', 'automation-launcher', 'server.js'),
    'utf8',
  )

  assert.match(serverSource, /https:\/\/ai\.tomwell\.net:56130\/api\/system\/config\/installer-versions/)
  assert.match(serverSource, /https:\/\/ai\.tomwell\.net:56130\/tos\/automation-helper\/download/)
  assert.match(serverSource, /DEFAULT_AUTOMATION_MODULE_MANIFEST_URL/)
  assert.match(serverSource, /isRunningAutomationAppOutdated/)
  assert.match(serverSource, /versionMismatch:\s*true/)
  assert.match(serverSource, /AUTOMATION_MODULE_UPDATE_PENDING/)
  assert.doesNotMatch(
    serverSource,
    /TOS_INSTALLER_VERSIONS_URL[^\n]*172\.16\.8\.13|TOS_AUTOMATION_HELPER_DOWNLOAD_URL[^\n]*172\.16\.8\.13/,
  )
})

test('automation helper installer payload includes adidas Materials collector entries and dependencies', () => {
  for (const scriptName of helperInstallerScripts) {
    const source = fs.readFileSync(path.join(scriptsDir, scriptName), 'utf8')

    assert.match(
      source,
      /Require-Path \(Join-Path \$ElectronDir "adidas-materials-main\.js"\) "adidas Materials collector entry"/,
      `${scriptName} must validate the adidas Materials collector entry`,
    )
    assert.match(
      source,
      /Copy-Item -LiteralPath \(Join-Path \$ElectronDir "adidas-materials-main\.js"\) -Destination \(Join-Path \$PayloadRoot "adidas-materials-main\.js"\) -Force/,
      `${scriptName} must copy the adidas Materials collector entry into the helper payload root`,
    )
    assert.match(
      source,
      /Require-Path \(Join-Path \$ElectronDir "adidas-materials-preload\.js"\) "adidas Materials preload entry"/,
      `${scriptName} must validate the adidas Materials preload entry`,
    )
    assert.match(
      source,
      /Copy-Item -LiteralPath \(Join-Path \$ElectronDir "adidas-materials-preload\.js"\) -Destination \(Join-Path \$PayloadRoot "adidas-materials-preload\.js"\) -Force/,
      `${scriptName} must copy the adidas Materials preload entry into the helper payload root`,
    )
    assert.match(
      source,
      /copy-automation-helper-dependencies\.js"\) \(Join-Path \$ElectronDir "node_modules"\) \(Join-Path \$PayloadRoot "node_modules"\) ws exceljs/,
      `${scriptName} must copy the collector runtime dependency closure`,
    )
  }
})

test('automation helper installers use the independent helper version file', () => {
  for (const scriptName of helperInstallerScripts) {
    const source = fs.readFileSync(path.join(scriptsDir, scriptName), 'utf8')

    assert.match(
      source,
      /automation-helper-version\.json/,
      `${scriptName} must read the independent helper version file`,
    )
    assert.doesNotMatch(
      source,
      /Join-Path \$RepoRoot "app-version\.json"/,
      `${scriptName} must not derive the helper installer version from the TOS app version`,
    )
    assert.match(
      source,
      /Copy-Item -LiteralPath \(Join-Path \$ElectronDir "automation-helper-version\.json"\) -Destination \(Join-Path \$PayloadRoot "automation-helper-version\.json"\) -Force/,
      `${scriptName} must copy the helper version file into the helper payload root`,
    )
  }
})

test('automation helper installers preserve module hot updates and include evidence runtime', () => {
  for (const scriptName of helperInstallerScripts) {
    const source = fs.readFileSync(path.join(scriptsDir, scriptName), 'utf8')
    assert.match(source, /Copy-(?:Item|AutomationAppsPayload).*automation-apps/)
    assert.match(source, /run-observer-helper/)
    assert.match(
      source,
      /Copy-Item -LiteralPath \(Join-Path \$ElectronDir "run-observer-helper"\) -Destination \(Join-Path \$PayloadRoot "run-observer-helper"\) -Recurse -Force/,
    )
  }
  const serverSource = fs.readFileSync(
    path.join(__dirname, '..', 'automation-launcher', 'server.js'),
    'utf8',
  )
  assert.match(serverSource, /\/api\/modules\/sync-all/)
  assert.match(serverSource, /\/module-update/)
  assert.match(serverSource, /runAutomationModuleSync/)
  assert.match(serverSource, /\/api\/run-observer\/evidence\/collect/)
})

test('automation helper installers register and forward the tos hot-update protocol', () => {
  for (const scriptName of helperInstallerScripts) {
    const source = fs.readFileSync(path.join(scriptsDir, scriptName), 'utf8')
    assert.match(source, /Software\\Classes\\tos|Software\Classes\tos/)
    assert.match(source, /FindProtocolUrl\(args\)/)
    assert.match(source, /--protocol/)
  }
})

test('automation helper installers fail before publishing without Playwright and XLSX runtimes', () => {
  for (const scriptName of helperInstallerScripts) {
    const source = fs.readFileSync(path.join(scriptsDir, scriptName), 'utf8')
    for (const dependency of ['playwright', 'xlsx']) {
      assert.match(
        source,
        new RegExp(`microsoft-login-n8n-demo\\\\node_modules\\\\${dependency}\\\\package\\.json`),
        `${scriptName} must validate the Microsoft/SAP ${dependency} runtime`,
      )
      assert.match(
        source,
        new RegExp(`playwright-console\\\\node_modules\\\\${dependency}\\\\package\\.json`),
        `${scriptName} must validate the shared ${dependency} runtime`,
      )
    }
    assert.match(source, /packaged Microsoft\/SAP Playwright dependency/)
    assert.match(source, /packaged shared Playwright dependency/)
  }
})

test('automation helper installers reclaim stale helper processes before replacing files', () => {
  for (const scriptName of helperInstallerScripts) {
    const source = fs.readFileSync(path.join(scriptsDir, scriptName), 'utf8')

    assert.match(
      source,
      /LooksLikeAutomationHelperPath/,
      `${scriptName} must identify stale helper processes outside the current install directory`,
    )
    assert.match(
      source,
      /TOS-Automation-Helper/,
      `${scriptName} must target TOS helper processes`,
    )
    assert.match(
      source,
      /(?:GetProcessesByName|KillHelperProcessesByName|StopHelperProcessesByName|StopMatchingProcesses)\("node"\)/,
      `${scriptName} must reclaim helper-owned node executors that hold automation-apps files open`,
    )
  }
})

test('automation helper installers warn before stopping running automation', () => {
  for (const scriptName of helperInstallerScripts) {
    const source = fs.readFileSync(path.join(scriptsDir, scriptName), 'utf8')

    assert.match(
      source,
      /HasRunningAutomationRisk/,
      `${scriptName} must detect a running helper before stopping executors`,
    )
    assert.match(
      source,
      /trackedAppCount/,
      `${scriptName} must treat tracked automation apps as an install-time risk`,
    )
  }

  const nsisSource = fs.readFileSync(path.join(scriptsDir, 'build-automation-helper-nsis-installer.ps1'), 'utf8')
  assert.match(
    nsisSource,
    /AutomationRunningExitCode = 10/,
    'NSIS installer cleanup helper must return a dedicated code when automation may be running',
  )
  assert.match(
    nsisSource,
    /MB_ICONEXCLAMATION\|MB_YESNO/,
    'NSIS installer must ask for explicit confirmation before stopping running automation',
  )
  assert.match(
    nsisSource,
    /--force/,
    'NSIS installer must only force-stop running automation after explicit confirmation',
  )
})

test('automation helper updates and uninstall keep local schedule data outside the install directory', () => {
  const coreSource = fs.readFileSync(
    path.join(scriptsDir, '..', 'automation-launcher', 'core.js'),
    'utf8',
  )
  const bootstrapSource = fs.readFileSync(
    path.join(scriptsDir, '..', 'automation-launcher', 'bootstrap.js'),
    'utf8',
  )

  assert.match(coreSource, /process\.env\.APPDATA[\s\S]*return path\.join\(roamingRoot, appName\)/)
  assert.match(bootstrapSource, /TMS_AUTOMATION_APP_NAME \|\| 'TOS'/)

  for (const scriptName of helperInstallerScripts) {
    const source = fs.readFileSync(path.join(scriptsDir, scriptName), 'utf8')
    assert.doesNotMatch(
      source,
      /(?:RMDir|Remove-Item)[^\r\n]*(?:automation-schedules|APPDATA[^\r\n]*[\\/]TOS(?:[\\/'" ]|$))/i,
      `${scriptName} must not delete the durable per-user schedule store`,
    )
  }
})

test('automation launcher reports helper version from the independent version file', () => {
  const source = fs.readFileSync(path.join(scriptsDir, '..', 'automation-launcher', 'server.js'), 'utf8')

  assert.match(
    source,
    /automation-helper-version\.json/,
    'automation launcher must read the independent helper version file',
  )
  assert.match(
    source,
    /TOS_AUTOMATION_HELPER_VERSION/,
    'automation launcher must still allow an explicit helper version override',
  )
})

test('local automation HTTP servers allow Chrome private network preflight', () => {
  const sources = [
    {
      label: 'automation launcher',
      file: path.join(scriptsDir, '..', 'automation-launcher', 'server.js'),
    },
    {
      label: 'shipping automation executor',
      file: path.join(scriptsDir, '..', 'automation-apps', 'shipping-automation-demo', 'server.mjs'),
    },
    {
      label: 'microsoft login executor',
      file: path.join(scriptsDir, '..', 'automation-apps', 'microsoft-login-n8n-demo', 'server.mjs'),
    },
    {
      label: 'playwright console',
      file: path.join(scriptsDir, '..', 'automation-apps', 'playwright-console', 'lib', 'server', 'index.js'),
    },
  ]

  for (const { label, file } of sources) {
    const source = fs.readFileSync(file, 'utf8')
    assert.match(
      source,
      /Access-Control-Allow-Private-Network/,
      `${label} must answer Chrome Private Network Access preflight requests`,
    )
    assert.match(
      source,
      /Access-Control-Allow-Private-Network['"]?\s*,?\s*['"]true|access-control-allow-private-network['"]?\s*:\s*['"]true/i,
      `${label} must explicitly allow private network requests from the HTTPS TOS page`,
    )
  }
})

test('automation helper dependency copier preserves nested Node resolution', () => {
  const { copyDependencyClosure } = require('./copy-automation-helper-dependencies')
  const root = fs.mkdtempSync(path.join(require('os').tmpdir(), 'tos-helper-deps-'))
  const sourceRoot = path.join(root, 'source-node-modules')
  const targetRoot = path.join(root, 'target-node-modules')

  writePackage(sourceRoot, 'collector', {
    dependencies: {
      lazystream: '1.0.0',
    },
  })
  writePackage(sourceRoot, 'lazystream', {
    dependencies: {
      'readable-stream': '2.0.0',
    },
  })
  writePackage(path.join(sourceRoot, 'lazystream', 'node_modules'), 'readable-stream', {
    dependencies: {
      'process-nextick-args': '1.0.0',
    },
  })
  writePackage(sourceRoot, 'readable-stream', {
    dependencies: {},
  })
  writePackage(sourceRoot, 'process-nextick-args', {
    dependencies: {},
  })

  const copied = copyDependencyClosure({
    sourceRoot,
    targetRoot,
    packageNames: ['collector'],
  })

  assert.deepEqual(copied, [
    'collector',
    'lazystream',
    'lazystream/node_modules/readable-stream',
    'process-nextick-args',
  ])
  assert.equal(fs.existsSync(path.join(targetRoot, 'lazystream', 'node_modules', 'readable-stream')), true)
  assert.equal(fs.existsSync(path.join(targetRoot, 'process-nextick-args')), true)
})

test('automation helper dependency copier materializes pnpm links as real directories', () => {
  const { copyDependencyClosure } = require('./copy-automation-helper-dependencies')
  const root = fs.mkdtempSync(path.join(require('os').tmpdir(), 'tos-helper-pnpm-link-'))
  const sourceRoot = path.join(root, 'source-node-modules')
  const targetRoot = path.join(root, 'target-node-modules')
  const pnpmNodeModules = path.join(sourceRoot, '.pnpm', 'ws@8.21.1', 'node_modules')
  writePackage(pnpmNodeModules, 'ws', { dependencies: {} })
  fs.mkdirSync(sourceRoot, { recursive: true })
  fs.symlinkSync(path.join(pnpmNodeModules, 'ws'), path.join(sourceRoot, 'ws'), 'junction')

  copyDependencyClosure({ sourceRoot, targetRoot, packageNames: ['ws'] })

  const packagedWs = path.join(targetRoot, 'ws')
  assert.equal(fs.lstatSync(packagedWs).isSymbolicLink(), false)
  assert.equal(fs.existsSync(path.join(packagedWs, 'package.json')), true)
})

function writePackage(sourceRoot, packageName, packageJson) {
  const packageDir = path.join(sourceRoot, ...packageName.split('/'))
  fs.mkdirSync(packageDir, { recursive: true })
  fs.writeFileSync(
    path.join(packageDir, 'package.json'),
    JSON.stringify({ name: packageName, version: '1.0.0', ...packageJson }, null, 2),
  )
  fs.writeFileSync(path.join(packageDir, 'index.js'), '')
}
