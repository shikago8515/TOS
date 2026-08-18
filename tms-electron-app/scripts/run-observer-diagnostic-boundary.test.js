const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')

const mainProcessPath = path.resolve(__dirname, '..', 'main-simple.js')
const preloadPath = path.resolve(__dirname, '..', 'preload.js')

test('diagnostic IPC is sender-gated and never accepts renderer filesystem paths', () => {
  const source = fs.readFileSync(mainProcessPath, 'utf8')

  assert.match(source, /ipcMain\.handle\('run-observer:collect-diagnostic',[\s\S]*?isTrustedIdentitySender\(event\)/)
  assert.match(source, /instanceId:\s*getRunObserverInstanceId\(\)/)
  assert.match(source, /allowedRoots:\s*\[getLogsDir\(\),\s*path\.join\(app\.getPath\('userData'\), 'automation-apps'\)\]/)
  assert.match(source, /const logFiles = \[\s*getDiagnosticsLogPath\(\),\s*getAutomationLauncherLogPath\(\),/)
  assert.doesNotMatch(source, /allowedRoots:\s*input\./)
  assert.doesNotMatch(source, /logFiles:\s*input\./)
})

test('diagnostic outbox is atomic, bounded, and exposed through narrow IPC methods', () => {
  const source = fs.readFileSync(mainProcessPath, 'utf8')
  const preload = fs.readFileSync(preloadPath, 'utf8')

  assert.match(source, /RUN_OBSERVER_MAX_BUNDLE_BYTES = 256 \* 1024/)
  assert.match(source, /RUN_OBSERVER_MAX_OUTBOX_FILES = 100/)
  assert.match(source, /RUN_OBSERVER_MAX_OUTBOX_BYTES = 16 \* 1024 \* 1024/)
  assert.match(source, /fs\.writeFileSync\(temporaryPath, content,[\s\S]*?fs\.renameSync\(temporaryPath, targetPath\)/)
  assert.match(source, /pruneRunObserverDiagnosticOutbox\(\)/)
  assert.match(source, /fs\.statSync\(filePath\)\.size > RUN_OBSERVER_MAX_BUNDLE_BYTES/)
  assert.match(preload, /collectRunDiagnostic:\s*\(input\)\s*=>\s*ipcRenderer\.invoke\('run-observer:collect-diagnostic', input\)/)
  assert.match(preload, /listPendingRunDiagnostics:\s*\(limit\)\s*=>\s*ipcRenderer\.invoke\('run-observer:list-pending-diagnostics', limit\)/)
  assert.match(preload, /acknowledgeRunDiagnostic:\s*\(bundleId\)\s*=>\s*ipcRenderer\.invoke\('run-observer:ack-diagnostic', bundleId\)/)
})

test('global incidents are atomically retained, redacted, rate-limited, and flushed fail-open', () => {
  const source = fs.readFileSync(mainProcessPath, 'utf8')

  assert.match(source, /process\.on\('uncaughtException'/)
  assert.match(source, /process\.on\('unhandledRejection'/)
  assert.match(source, /webContents\.on\('render-process-gone'/)
  assert.match(source, /RUN_OBSERVER_MAX_INCIDENT_BYTES = 32 \* 1024/)
  assert.match(source, /RUN_OBSERVER_MAX_INCIDENT_FILES = 200/)
  assert.match(source, /RUN_OBSERVER_MAX_INCIDENT_OUTBOX_BYTES = 4 \* 1024 \* 1024/)
  assert.match(source, /RUN_OBSERVER_INCIDENT_RATE_MAX = 20/)
  assert.match(source, /sanitizeRunObserverIncidentText/)
  assert.match(source, /fs\.writeFileSync\(temporaryPath, content,[\s\S]*?fs\.renameSync\(temporaryPath, targetPath\)/)
  assert.match(source, /path: '\/api\/run-observer\/incidents'/)
  assert.match(source, /Deliberately do not await network I\/O in the fatal handler/)
  assert.doesNotMatch(source, /uncaughtException'[\s\S]{0,1200}await flushRunObserverIncidentOutbox/)
})
