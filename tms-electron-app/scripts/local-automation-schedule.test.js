const assert = require('node:assert/strict')
const fs = require('node:fs')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')

const {
  computeNextRunAt,
  createLocalAutomationScheduler,
  protectSecretWithDpapi,
  unprotectSecretWithDpapi,
} = require('../automation-launcher/local-scheduler')

function removeTestDirectory(directory) {
  fs.rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
}

function closeTestServer(server) {
  return new Promise((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve())
  })
}

test('local scheduler calculates daily and weekly times in the machine timezone', () => {
  const after = new Date(2026, 7, 21, 10, 30)
  const daily = new Date(computeNextRunAt({ cadence: 'daily', runTime: '09:15', weekdays: [] }, after))
  const weekly = new Date(computeNextRunAt({ cadence: 'weekly', runTime: '08:00', weekdays: [1, 3] }, after))

  assert.equal(daily.getDate(), 22)
  assert.equal(daily.getHours(), 9)
  assert.equal(daily.getMinutes(), 15)
  assert.equal(weekly.getDay(), 1)
  assert.equal(weekly.getDate(), 24)
})

test('local scheduler encrypts and decrypts credentials with Windows DPAPI', {
  skip: process.platform !== 'win32',
}, async () => {
  const plaintext = '本机调度器凭据加密往返-✓'
  const ciphertext = await protectSecretWithDpapi(plaintext)

  assert.notEqual(ciphertext, plaintext)
  assert.equal(await unprotectSecretWithDpapi(ciphertext), plaintext)
})

test('local scheduler stores the workbook locally, hides credentials, and executes without a web page', async t => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tos-local-scheduler-'))
  t.after(() => removeTestDirectory(dataDir))
  let currentTime = new Date(2026, 7, 21, 8, 0)
  let receivedBody = null
  const executor = http.createServer((request, response) => {
    let raw = ''
    request.setEncoding('utf8')
    request.on('data', chunk => { raw += chunk })
    request.on('end', () => {
      receivedBody = JSON.parse(raw)
      response.writeHead(200, { 'Content-Type': 'application/json' })
      response.end(JSON.stringify({ ok: true, message: 'scheduled run complete' }))
    })
  })
  await new Promise(resolve => executor.listen(0, '127.0.0.1', resolve))
  t.after(() => closeTestServer(executor))
  const address = executor.address()
  assert(address && typeof address === 'object')

  const scheduler = createLocalAutomationScheduler({
    userDataDir: dataDir,
    now: () => new Date(currentTime),
    protectSecret: async value => `protected:${Buffer.from(value).toString('base64')}`,
    unprotectSecret: async value => Buffer.from(value.replace(/^protected:/, ''), 'base64').toString('utf8'),
    launchAutomationApp: async () => ({ success: true }),
    getAutomationAppById: () => ({ url: `http://127.0.0.1:${address.port}` }),
  })

  const created = await scheduler.createSchedule({
    automationId: 'shipping-automation',
    automationTitle: 'VENT',
    routePath: '/web-automation/scenarios/shipping-automation',
    scheduleName: 'morning shipping',
    cadence: 'daily',
    runTime: '09:00',
    weekdays: [1, 2, 3, 4, 5],
    accountKey: 'default',
    appId: 'shipping-automation-demo',
    executorPath: '/api/run-shipping-file',
    executorToken: 'executor-token',
    requestPayload: {
      shipmentScanAction: 'assign-equipment-id',
      fillOriginDeclaration: true,
    },
    credentials: { username: 'user@example.com', password: 'secret-password' },
    sourceFileName: 'shipping.xlsx',
    sourceFileType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    sourceFileBase64: Buffer.from('workbook-content').toString('base64'),
  })

  const storeText = fs.readFileSync(path.join(dataDir, 'automation-schedules', 'schedules.json'), 'utf8')
  assert(!storeText.includes('secret-password'))
  assert(!storeText.includes('workbook-content'))
  assert.equal((await scheduler.listSchedules('shipping-automation')).length, 1)

  const backupPath = path.join(dataDir, 'automation-schedules', 'schedules.json.bak')
  assert.equal(fs.existsSync(backupPath), true)
  fs.writeFileSync(path.join(dataDir, 'automation-schedules', 'schedules.json'), '{broken', 'utf8')

  const reloadedScheduler = createLocalAutomationScheduler({
    userDataDir: dataDir,
    now: () => new Date(currentTime),
    protectSecret: async value => `protected:${Buffer.from(value).toString('base64')}`,
    unprotectSecret: async value => Buffer.from(value.replace(/^protected:/, ''), 'base64').toString('utf8'),
    launchAutomationApp: async () => ({ success: true }),
    getAutomationAppById: () => ({ url: `http://127.0.0.1:${address.port}` }),
  })
  assert.equal((await reloadedScheduler.listSchedules('shipping-automation')).length, 1)
  assert.doesNotThrow(() => JSON.parse(
    fs.readFileSync(path.join(dataDir, 'automation-schedules', 'schedules.json'), 'utf8'),
  ))

  currentTime = new Date(2026, 7, 21, 9, 1)
  await reloadedScheduler.tick()

  assert.equal(receivedBody.fileName, 'shipping.xlsx')
  assert.equal(Buffer.from(receivedBody.fileBase64, 'base64').toString('utf8'), 'workbook-content')
  assert.equal(receivedBody.username, 'user@example.com')
  assert.equal(receivedBody.password, 'secret-password')
  assert.equal(receivedBody.headless, true)
  assert.equal(receivedBody.browserMode, 'local')
  assert.equal(receivedBody.shipmentScanAction, 'assign-equipment-id')
  assert.equal(receivedBody.fillOriginDeclaration, true)
  const [finished] = await reloadedScheduler.listSchedules('shipping-automation')
  assert.equal(finished.scheduleId, created.scheduleId)
  assert.equal(finished.lastStatus, 'success')
  assert.equal(finished.lastMessage, 'scheduled run complete')
})

test('local scheduler executes a no-Excel module without injecting file fields', async t => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tos-local-scheduler-no-file-'))
  t.after(() => removeTestDirectory(dataDir))
  let currentTime = new Date(2026, 7, 21, 8, 0)
  let receivedBody = null
  const executor = http.createServer((request, response) => {
    let raw = ''
    request.setEncoding('utf8')
    request.on('data', chunk => { raw += chunk })
    request.on('end', () => {
      receivedBody = JSON.parse(raw)
      response.writeHead(200, { 'Content-Type': 'application/json' })
      response.end(JSON.stringify({ ok: true, message: 'ticket collection complete' }))
    })
  })
  await new Promise(resolve => executor.listen(0, '127.0.0.1', resolve))
  t.after(() => closeTestServer(executor))
  const address = executor.address()
  assert(address && typeof address === 'object')

  const scheduler = createLocalAutomationScheduler({
    userDataDir: dataDir,
    now: () => new Date(currentTime),
    protectSecret: async value => `protected:${Buffer.from(value).toString('base64')}`,
    unprotectSecret: async value => Buffer.from(value.replace(/^protected:/, ''), 'base64').toString('utf8'),
    launchAutomationApp: async () => ({ success: true }),
    getAutomationAppById: () => ({ url: `http://127.0.0.1:${address.port}` }),
  })

  const created = await scheduler.createSchedule({
    automationId: 'ticket-owner-statistics',
    automationTitle: '统计 ticket 归属 自动化',
    routePath: '/web-automation/scenarios/ticket-owner-statistics',
    scheduleName: 'daily ticket collection',
    cadence: 'daily',
    runTime: '09:00',
    accountKey: 'default',
    appId: 'microsoft-login-n8n-demo',
    executorPath: '/api/run-ticket-owner-statistics',
    executorToken: 'executor-token',
    requestPayload: { notificationEmail: 'ops@example.com' },
    credentials: { username: 'user@example.com', password: 'secret-password' },
    sourceFileMode: 'none',
  })

  assert.equal(created.sourceFileMode, 'none')
  assert.equal(created.sourceFileName, '')
  assert.equal(created.sourceFileSize, 0)
  currentTime = new Date(2026, 7, 21, 9, 1)
  await scheduler.tick()

  assert.equal(receivedBody.fileName, undefined)
  assert.equal(receivedBody.fileBase64, undefined)
  assert.equal(receivedBody.username, 'user@example.com')
  assert.equal(receivedBody.notificationEmail, 'ops@example.com')
  const [finished] = await scheduler.listSchedules('ticket-owner-statistics')
  assert.equal(finished.lastStatus, 'success')
})

test('YUEN TAI schedule registers Beijing history and runs in visible Chrome with checkpoint context', async t => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tos-local-scheduler-beijing-'))
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }))
  let currentTime = new Date(2026, 7, 26, 21, 0)
  let startRequest = null
  let executorBody = null
  const backend = http.createServer((request, response) => {
    let raw = ''
    request.setEncoding('utf8')
    request.on('data', chunk => { raw += chunk })
    request.on('end', () => {
      startRequest = { headers: request.headers, body: JSON.parse(raw) }
      response.writeHead(200, { 'Content-Type': 'application/json' })
      response.end(JSON.stringify({
        ok: true,
        run: { runId: 'scheduled-run-1' },
        batch: { batchId: 'scheduled-batch-1', checkpoint: { status: 'pending' } },
        attempt: {
          attemptId: 'scheduled-attempt-1',
          checkpointPath: '/api/automation-executor/xinlongtai-shipping-automation/batches/scheduled-batch-1/checkpoint',
          checkpointToken: 'checkpoint-capability',
        },
      }))
    })
  })
  await new Promise(resolve => backend.listen(0, '127.0.0.1', resolve))
  t.after(() => backend.close())
  const backendAddress = backend.address()
  assert(backendAddress && typeof backendAddress === 'object')

  const executor = http.createServer((request, response) => {
    let raw = ''
    request.setEncoding('utf8')
    request.on('data', chunk => { raw += chunk })
    request.on('end', () => {
      executorBody = JSON.parse(raw)
      response.writeHead(200, { 'Content-Type': 'application/json' })
      response.end(JSON.stringify({ ok: true, message: 'visible scheduled run complete' }))
    })
  })
  await new Promise(resolve => executor.listen(0, '127.0.0.1', resolve))
  t.after(() => executor.close())
  const executorAddress = executor.address()
  assert(executorAddress && typeof executorAddress === 'object')
  const logPath = path.join(dataDir, 'shipping-automation-demo.log')
  fs.writeFileSync(logPath, 'executor started', 'utf8')

  const scheduler = createLocalAutomationScheduler({
    userDataDir: dataDir,
    now: () => new Date(currentTime),
    protectSecret: async value => `protected:${Buffer.from(value).toString('base64')}`,
    unprotectSecret: async value => Buffer.from(value.replace(/^protected:/, ''), 'base64').toString('utf8'),
    launchAutomationApp: async () => ({ success: true, logPath }),
    getAutomationAppById: () => ({ url: `http://127.0.0.1:${executorAddress.port}` }),
  })
  const scheduleId = 'yuen-tai-schedule-1'
  await scheduler.createSchedule({
    scheduleId,
    automationId: 'xinlongtai-shipping-automation',
    automationTitle: 'YUEN TAI+XO',
    routePath: '/web-automation/scenarios/xinlongtai-shipping-automation',
    scheduleName: 'YUEN TAI nightly',
    cadence: 'daily',
    runTime: '22:00',
    appId: 'shipping-automation-demo',
    executorPath: '/api/run-xinlongtai-shipping-file',
    executorToken: 'executor-token',
    requestPayload: { requireDesktopUtilityPreflight: true },
    credentials: { username: 'user@example.com', password: 'secret-password' },
    sourceFileName: 'shipping.xlsx',
    sourceFileType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    sourceFileBase64: Buffer.from('workbook-content').toString('base64'),
    scheduledRun: {
      backendBaseUrl: `http://127.0.0.1:${backendAddress.port}/tos/desktop-api`,
      scheduleId,
      startPath: '/api/automation-executor/xinlongtai-shipping-automation/scheduled-runs',
      capabilityToken: 'schedule-capability-secret',
      capabilityExpiresAt: '2027-08-26T00:00:00Z',
      requireVisibleBrowser: true,
    },
  })

  const storeText = fs.readFileSync(path.join(dataDir, 'automation-schedules', 'schedules.json'), 'utf8')
  assert.doesNotMatch(storeText, /schedule-capability-secret|secret-password/)
  currentTime = new Date(2026, 7, 26, 22, 1)
  await scheduler.tick()

  assert.equal(startRequest.headers['x-tos-automation-schedule-token'], 'schedule-capability-secret')
  assert.equal(startRequest.body.scheduleId, scheduleId)
  assert.equal(startRequest.body.sourceFileName, 'shipping.xlsx')
  assert.equal(executorBody.headless, false)
  assert.equal(executorBody.requireDesktopUtilityPreflight, true)
  assert.equal(executorBody.backendRunId, 'scheduled-run-1')
  assert.equal(executorBody.batchId, 'scheduled-batch-1')
  assert.equal(executorBody.attemptId, 'scheduled-attempt-1')
  assert.equal(executorBody.checkpoint.checkpointToken, 'checkpoint-capability')
  assert.equal(executorBody.scheduledExecutionLogPath, logPath)
  const [finished] = await scheduler.listSchedules('xinlongtai-shipping-automation')
  assert.equal(finished.visibleBrowser, true)
  assert.equal(finished.serverHistoryEnabled, true)
  assert.equal(finished.lastStatus, 'success')
})
