const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')

const appRoot = path.join(
  __dirname,
  '..',
  'automation-apps',
  'microsoft-login-n8n-demo'
)
const serverPath = path.join(appRoot, 'server.mjs')
const configPath = path.join(appRoot, 'executor.config.json')

test('PO decision Task Center load has a dedicated slow-page timeout', () => {
  const serverSource = fs.readFileSync(serverPath, 'utf8')
  const config = JSON.parse(fs.readFileSync(configPath, 'utf8'))

  assert.equal(config.navigationTimeoutMs, 45000)
  assert.equal(config.taskCenterLoadTimeoutMs, 180000)
  assert.match(serverSource, /DEFAULT_TASK_CENTER_LOAD_TIMEOUT_MS = 180000/)
  assert.match(serverSource, /openTaskCenter\(page, taskCenterLoadTimeoutMs\)/)
  assert.match(
    serverSource,
    /configureTaskCenterFilter\(page, taskCenterLoadTimeoutMs\)/
  )
})

test('PO decision recognizes both legacy IDs and the current labelled Task Type control', () => {
  const serverSource = fs.readFileSync(serverPath, 'utf8')

  assert.match(serverSource, /taskDefinitionFilter-arrow/)
  assert.match(serverSource, /normalize-space\(\)='Task Type'/)
  assert.match(serverSource, /aria-label\*='Task Type'/)
  assert.match(serverSource, /input\[placeholder\*='Task Title'\]/)
})

test('Task Center readiness requires the inner worklist and recovers a shell-only load', () => {
  const serverSource = fs.readFileSync(serverPath, 'utf8')

  assert.match(serverSource, /isTaskCenterSurfaceReady\(page\)/)
  assert.match(serverSource, /readAllBodySnippet\(page, 3000\)/)
  assert.match(serverSource, /isTaskCenterShellOnly\(debugInfo\)/)
  assert.match(serverSource, /recoverTaskCenterReadyFromShell/)
  assert.match(serverSource, /page\.reload\(\{/)
  assert.match(serverSource, /task-center-slow-load/)
})
