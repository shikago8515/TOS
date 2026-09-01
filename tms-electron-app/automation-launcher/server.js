const http = require('http')
const crypto = require('crypto')
const fs = require('fs')
const https = require('https')
const os = require('os')
const path = require('path')
const { spawn } = require('child_process')
const { launchAdidasMaterialsCollector } = require('./adidas-materials-direct')
const { createLocalAutomationScheduler } = require('./local-scheduler')
const { createRunObserverEvidenceBridge } = require('./run-observer-evidence')
const { createTrustedDeviceRuntime } = require('./trusted-device-runtime')

const TRUSTED_SCHEDULE_ORIGINS = new Set([
  'https://ai.tomwell.net',
  'https://ai.tomwell.net:56130',
  'http://218.240.184.58',
  'http://172.16.48.208',
  'http://172.16.8.13',
])
const {
  DEFAULT_AUTOMATION_MODULE_MANIFEST_URL,
  cancelAutomationRun,
  getAutomationApps,
  getAutomationAppById,
  getAutomationAppIdentityConflict,
  isAutomationAppBusy,
  isAutomationAppHealthForApp,
  isRunningAutomationAppOutdated,
  launchAutomationApp,
  loadAutomationAppRegistry,
  requestAutomationAppHealthPayload,
  resolveTrustedAutomationModuleManifestUrl,
  resolveUserDataDir,
  shutdownAutomationApps,
  syncAutomationModules,
  stopAutomationApp,
} = require('./core')

const processMap = new Map()
const host = process.env.TMS_AUTOMATION_LAUNCHER_HOST || '127.0.0.1'
const port = Number(process.env.TMS_AUTOMATION_LAUNCHER_PORT || 3210)
const helperPackageId = process.env.TOS_AUTOMATION_HELPER_PACKAGE_ID || 'automation-helper'
const installerVersionsUrl = process.env.TOS_INSTALLER_VERSIONS_URL
  || 'https://ai.tomwell.net:56130/api/system/config/installer-versions'
const helperInstallerDownloadUrl = process.env.TOS_AUTOMATION_HELPER_DOWNLOAD_URL
  || 'https://ai.tomwell.net:56130/tos/automation-helper/download'
const automationModuleManifestUrl = process.env.TOS_AUTOMATION_MODULE_MANIFEST_URL
  || process.env.TMS_AUTOMATION_MODULE_MANIFEST_URL
  || DEFAULT_AUTOMATION_MODULE_MANIFEST_URL
const enableModuleUpdates = process.env.TOS_AUTOMATION_MODULE_UPDATES !== '0'
const enableStartupModuleSync = process.env.TOS_AUTOMATION_MODULE_STARTUP_SYNC !== '0'
// 该开关只由仓库内的本地开发启动脚本设置。固定 CLI 标记避免依赖
// Start-Process 的环境继承；二者都不携带目录值，启用后仍只读取
// %APPDATA%/TOS-Automation-Helper/logs。
const useInstalledHelperLogs = process.argv.slice(2).includes('--tos-local-read-installed-helper-logs')
  || process.env.TOS_LOCAL_READ_INSTALLED_HELPER_LOGS === '1'
const moduleSyncIntervalMs = Math.max(
  Number(process.env.TOS_AUTOMATION_MODULE_SYNC_INTERVAL_MS || 15 * 60 * 1000),
  60 * 1000,
)
const pendingModuleRestartIntervalMs = Math.max(
  Number(process.env.TOS_AUTOMATION_MODULE_PENDING_RESTART_INTERVAL_MS || 5000),
  1000,
)
const automationAppRoot = process.env.TMS_AUTOMATION_APP_ROOT
  ? path.resolve(process.env.TMS_AUTOMATION_APP_ROOT)
  : path.resolve(__dirname, '..', 'automation-apps')
const userDataDir = resolveUserDataDir({
  userDataDir: process.env.TMS_AUTOMATION_LAUNCHER_DATA_DIR,
  appName: process.env.TMS_AUTOMATION_APP_NAME || 'TOS',
})

const helperVersion = resolveHelperVersion()
const sharedOptions = {
  automationAppRoot,
  processMap,
  userDataDir,
  helperVersion,
  automationModuleManifestUrl,
  enableModuleUpdates,
  baseEnv: helperVersion
    ? { TOS_AUTOMATION_HELPER_VERSION: helperVersion }
    : {},
}
const runObserverEvidence = createRunObserverEvidenceBridge({
  automationAppRoot,
  userDataDir,
  useInstalledHelperLogs,
  getAutomationEntries: () => loadAutomationAppRegistry(automationAppRoot),
})
const localScheduler = createLocalAutomationScheduler({
  userDataDir,
  launchAutomationApp,
  getAutomationAppById,
  sharedOptions,
})
// Helper-only identity keys are protected by the packaged native CurrentUser DPAPI bridge.
// Keep launcher startup independent from script-host based key protection.
const trustedDeviceRuntime = createTrustedDeviceRuntime({
  userDataDir,
  automationAppRoot,
  helperVersion,
  useInstalledHelperLogs,
  getAutomationEntries: () => loadAutomationAppRegistry(automationAppRoot),
  onStateChange: (state) => console.log(`Trusted device state changed: ${state}`),
  onError: (error) => console.error(`Trusted device operation failed: ${error?.code || 'UNAVAILABLE'}`),
})

const moduleSyncState = {
  running: false,
  startedAt: '',
  finishedAt: '',
  lastReason: '',
  lastResult: null,
  lastError: '',
  pendingRestarts: new Map(),
  appliedRestarts: [],
}

const server = http.createServer(async (req, res) => {
  try {
    setCorsHeaders(res)

    if (req.method === 'OPTIONS') {
      res.writeHead(204)
      res.end()
      return
    }

    const requestUrl = new URL(req.url || '/', `http://${host}:${port}`)

    if (req.method === 'GET' && (requestUrl.pathname === '/' || requestUrl.pathname === '/update')) {
      sendHtml(res, 200, renderUpdatePanelHtml())
      return
    }

    if (req.method === 'GET' && requestUrl.pathname === '/module-update') {
      sendHtml(res, 200, renderModuleUpdatePanelHtml())
      return
    }

    if (req.method === 'GET' && (requestUrl.pathname === '/health' || requestUrl.pathname === '/api/health')) {
      sendJson(res, 200, {
        ok: true,
        version: helperVersion,
        helperVersion,
        host,
        port,
        pid: process.pid,
        automationAppRoot,
        userDataDir,
        automationModuleManifestUrl,
        enableModuleUpdates,
        enableStartupModuleSync,
        useInstalledHelperLogs,
        trackedAppCount: processMap.size,
        moduleSync: toPublicModuleSyncState(),
        localScheduler: localScheduler.getStatus(),
        trustedDevice: toTrustedDeviceHealth(trustedDeviceRuntime.getStatus()),
      })
      return
    }

    if (requestUrl.pathname.startsWith('/api/trusted-device/')) {
      if (!runObserverEvidence.isTrustedOrigin(req.headers.origin)) {
        sendJson(res, 403, { ok: false, code: 'TRUSTED_DEVICE_ORIGIN_DENIED' })
        return
      }
      if (req.method === 'GET' && requestUrl.pathname === '/api/trusted-device/status') {
        sendJson(res, 200, trustedDeviceRuntime.getStatus())
        return
      }
      if (req.method === 'POST' && requestUrl.pathname === '/api/trusted-device/pairing') {
        const status = await trustedDeviceRuntime.requestPairing()
        sendJson(res, 200, status)
        return
      }
      if (req.method === 'POST' && requestUrl.pathname === '/api/trusted-device/pairing/complete') {
        const status = await trustedDeviceRuntime.completePairing()
        sendJson(res, 200, status)
        return
      }
      sendJson(res, 404, { ok: false, code: 'TRUSTED_DEVICE_ROUTE_NOT_FOUND' })
      return
    }

    if (requestUrl.pathname === '/api/schedules' || requestUrl.pathname.startsWith('/api/schedules/')) {
      if (!isTrustedScheduleOrigin(req.headers.origin)) {
        sendJson(res, 403, { ok: false, code: 'SCHEDULE_ORIGIN_DENIED', message: '当前页面无权管理本机定时任务。' })
        return
      }

      if (req.method === 'GET' && requestUrl.pathname === '/api/schedules') {
        const schedules = await localScheduler.listSchedules(requestUrl.searchParams.get('automationId') || '')
        sendJson(res, 200, { ok: true, schedules })
        return
      }

      if (req.method === 'POST' && requestUrl.pathname === '/api/schedules') {
        const requestBody = await readJsonBody(req, 90 * 1024 * 1024)
        const schedule = await localScheduler.createSchedule(requestBody)
        sendJson(res, 201, { ok: true, schedule })
        return
      }

      const scheduleRouteMatch = requestUrl.pathname.match(/^\/api\/schedules\/([^/]+)(?:\/(run-now))?$/)
      if (scheduleRouteMatch) {
        const scheduleId = decodeURIComponent(scheduleRouteMatch[1])
        const action = scheduleRouteMatch[2] || ''
        if (req.method === 'POST' && action === 'run-now') {
          const schedule = await localScheduler.runNow(scheduleId)
          sendJson(res, 200, { ok: true, schedule })
          return
        }
        if (req.method === 'PATCH' && !action) {
          const requestBody = await readJsonBody(req)
          const schedule = await localScheduler.setEnabled(scheduleId, requestBody.enabled)
          sendJson(res, 200, { ok: true, schedule })
          return
        }
        if (req.method === 'DELETE' && !action) {
          sendJson(res, 200, await localScheduler.deleteSchedule(scheduleId))
          return
        }
      }

      sendJson(res, 404, { ok: false, code: 'SCHEDULE_ROUTE_NOT_FOUND' })
      return
    }

    if (req.method === 'GET' && requestUrl.pathname === '/api/update/status') {
      const status = await getHelperUpdateStatus()
      sendJson(res, status.ok ? 200 : 502, status)
      return
    }

    if (req.method === 'POST' && requestUrl.pathname === '/api/update/download') {
      const status = await getHelperUpdateStatus()
      if (!status.ok) {
        sendJson(res, 502, status)
        return
      }

      const result = await downloadLatestHelperInstaller(status)
      sendJson(res, result.success ? 200 : 500, result)
      return
    }

    if (req.method === 'GET' && requestUrl.pathname === '/api/modules/sync-status') {
      sendJson(res, 200, {
        ok: true,
        ...toPublicModuleSyncState(),
      })
      return
    }

    if (req.method === 'POST' && requestUrl.pathname === '/api/modules/sync-all') {
      const requestBody = await readJsonBody(req)
      const forceUpdate = readBooleanParam(requestUrl.searchParams.get('forceUpdate'))
        || readBooleanParam(requestBody.forceUpdate)
      const requestedManifestUrl = String(requestBody.automationModuleManifestUrl || '').trim()
      const trustedManifestUrl = resolveTrustedAutomationModuleManifestUrl(requestedManifestUrl)
      if (requestedManifestUrl && !trustedManifestUrl) {
        sendJson(res, 400, {
          ok: false,
          code: 'UNTRUSTED_AUTOMATION_MODULE_MANIFEST_URL',
          message: 'Automation module manifest URL is not a trusted TOS endpoint.',
        })
        return
      }
      const result = await runAutomationModuleSync({
        reason: 'manual',
        forceUpdate,
        automationModuleManifestUrl: trustedManifestUrl || sharedOptions.automationModuleManifestUrl,
      })
      sendJson(res, result.ok === false ? 502 : 200, result)
      return
    }

    if (requestUrl.pathname.startsWith('/api/run-observer/evidence/')) {
      if (!runObserverEvidence.isTrustedOrigin(req.headers.origin)) {
        sendJson(res, 403, { ok: false, code: 'EVIDENCE_ORIGIN_DENIED' })
        return
      }
      if (req.method === 'GET' && requestUrl.pathname === '/api/run-observer/evidence/sources') {
        const sources = await runObserverEvidence.listSources()
        sendJson(res, 200, { ok: true, helperVersion, sources })
        return
      }
      if (req.method === 'POST' && requestUrl.pathname === '/api/run-observer/evidence/collect') {
        const requestBody = await readJsonBody(req, 64 * 1024)
        const response = await runObserverEvidence.collect(requestBody)
        sendJson(res, 200, { ok: true, response })
        return
      }
      sendJson(res, 404, { ok: false, code: 'EVIDENCE_ROUTE_NOT_FOUND' })
      return
    }

    if (req.method === 'GET' && requestUrl.pathname === '/api/apps') {
      const apps = await getAutomationApps(sharedOptions)
      sendJson(res, 200, {
        ok: true,
        apps: apps.map(toPublicAutomationApp),
      })
      return
    }

    if (req.method === 'POST' && requestUrl.pathname === '/api/adidas-materials/start') {
      const result = await launchAdidasMaterialsCollector({ userDataDir })
      sendJson(res, result.success ? 200 : 500, result)
      return
    }

    const runCancelRouteMatch = requestUrl.pathname.match(/^\/api\/apps\/([^/]+)\/runs\/([^/]+)\/cancel$/)
    if (req.method === 'POST' && runCancelRouteMatch) {
      const appId = decodeURIComponent(runCancelRouteMatch[1])
      const runId = decodeURIComponent(runCancelRouteMatch[2])
      const requestBody = await readJsonBody(req)
      const result = await cancelAutomationRun(appId, runId, {
        ...sharedOptions,
        reason: requestBody.reason || 'automation-launcher',
      })
      sendJson(res, result.success ? 200 : 500, result)
      return
    }

    const proxyRouteMatch = requestUrl.pathname.match(/^\/api\/apps\/([^/]+)\/proxy(?:\/(.*))?$/)
    if (proxyRouteMatch) {
      const appId = decodeURIComponent(proxyRouteMatch[1])
      const proxyPath = `/${proxyRouteMatch[2] || ''}${requestUrl.search || ''}`
      await proxyAutomationAppRequest(appId, proxyPath, req, res)
      return
    }

    const appRouteMatch = requestUrl.pathname.match(/^\/api\/apps\/([^/]+)\/(start|stop)$/)
    if (req.method === 'POST' && appRouteMatch) {
      const appId = decodeURIComponent(appRouteMatch[1])
      const action = appRouteMatch[2]
      const requestBody = action === 'start' ? await readJsonBody(req) : {}
      const requestedForceUpdate = readBooleanParam(requestUrl.searchParams.get('forceUpdate')) || readBooleanParam(requestBody.forceUpdate)
      const requestedManifestUrl = String(requestBody.automationModuleManifestUrl || '').trim()
      const trustedManifestUrl = resolveTrustedAutomationModuleManifestUrl(requestedManifestUrl)
      if (requestedManifestUrl && !trustedManifestUrl) {
        sendJson(res, 400, {
          ok: false,
          code: 'UNTRUSTED_AUTOMATION_MODULE_MANIFEST_URL',
          message: 'Automation module manifest URL is not a trusted TOS endpoint.',
        })
        return
      }
      const selectedApp = action === 'start' ? getAutomationAppById(appId, sharedOptions) : null
      const runningHealth = selectedApp
        ? await requestAutomationAppHealthPayload(selectedApp, 700)
        : null
      const forceUpdate = requestedForceUpdate
        || isRunningAutomationAppOutdated(selectedApp, runningHealth)
      const result = action === 'start'
        ? await launchAutomationApp(appId, {
          ...sharedOptions,
          forceUpdate,
          automationModuleManifestUrl: trustedManifestUrl || sharedOptions.automationModuleManifestUrl,
        })
        : stopAutomationApp(appId, sharedOptions)
      if (action === 'start' && result && result.updatePending) {
        markModuleRestartPending(appId, result)
      }
      sendJson(res, result.success ? 200 : 500, toPublicAutomationResult(result, appId))
      return
    }

    sendJson(res, 404, {
      ok: false,
      message: 'Not found',
      path: requestUrl.pathname,
      method: req.method,
    })
  } catch (error) {
    sendJson(res, error.statusCode || 500, {
      ok: false,
      code: String(error?.code || 'AUTOMATION_LAUNCHER_ERROR'),
      message: error instanceof Error ? error.message : String(error),
    })
  }
})

server.listen(port, host, () => {
  console.log(`Automation launcher listening on http://${host}:${port}`)
  startAutomationModuleBackgroundSync()
  localScheduler.start().catch(error => {
    console.error(`Local scheduler failed to start: ${error.message}`)
  })
  trustedDeviceRuntime.start().catch(error => {
    console.error(`Trusted device runtime failed to start: ${error?.code || 'UNAVAILABLE'}`)
  })
})

function toTrustedDeviceHealth(status) {
  return {
    available: Boolean(status?.available),
    state: String(status?.state || 'unavailable'),
    bound: Boolean(status?.bound),
    evidenceConnected: Boolean(status?.evidenceConnected),
  }
}

function startAutomationModuleBackgroundSync() {
  if (!enableModuleUpdates) {
    return
  }

  if (enableStartupModuleSync) {
    const startupTimer = setTimeout(() => {
      runAutomationModuleSync({ reason: 'startup' }).catch((error) => {
        console.error(`Automation module startup sync failed: ${error.message}`)
      })
    }, 1500)
    startupTimer.unref?.()
  }

  const syncTimer = setInterval(() => {
    runAutomationModuleSync({ reason: 'background' }).catch((error) => {
      console.error(`Automation module background sync failed: ${error.message}`)
    })
  }, moduleSyncIntervalMs)
  syncTimer.unref?.()

  const pendingTimer = setInterval(() => {
    reconcilePendingModuleRestarts().catch((error) => {
      console.error(`Automation module pending restart check failed: ${error.message}`)
    })
  }, pendingModuleRestartIntervalMs)
  pendingTimer.unref?.()
}

async function runAutomationModuleSync(options = {}) {
  if (!enableModuleUpdates) {
    return {
      ok: true,
      running: false,
      enabled: false,
      skippedReason: 'module-updates-disabled',
      pendingRestarts: toPublicPendingRestarts(),
    }
  }

  if (moduleSyncState.running) {
    return {
      ok: true,
      running: true,
      ...toPublicModuleSyncState(),
    }
  }

  moduleSyncState.running = true
  moduleSyncState.startedAt = new Date().toISOString()
  moduleSyncState.finishedAt = ''
  moduleSyncState.lastReason = options.reason || 'manual'
  moduleSyncState.lastError = ''

  try {
    const result = await syncAutomationModules({
      ...sharedOptions,
      forceUpdate: Boolean(options.forceUpdate),
      automationModuleManifestUrl: options.automationModuleManifestUrl
        || sharedOptions.automationModuleManifestUrl,
    })
    queuePendingRestartsFromSyncResult(result, options.reason || 'manual')
    if ((options.reason || 'manual') === 'manual') {
      await reconcilePendingModuleRestarts()
    }

    const pendingRestarts = toPublicPendingRestarts()
    const pendingAppIds = new Set(pendingRestarts.map((item) => item.appId))
    const finalizedResult = {
      ...result,
      pendingRestart: pendingRestarts.length,
      modules: Array.isArray(result.modules)
        ? result.modules.map((item) => (
          item?.pendingRestart && !pendingAppIds.has(item.id)
            ? { ...item, status: 'installed-restarted', pendingRestart: false }
            : item
        ))
        : [],
    }
    moduleSyncState.lastResult = finalizedResult
    moduleSyncState.lastError = finalizedResult.error || ''
    return {
      ...finalizedResult,
      running: false,
      reason: moduleSyncState.lastReason,
      pendingRestarts,
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    moduleSyncState.lastError = message
    const result = {
      ok: false,
      running: false,
      reason: moduleSyncState.lastReason,
      startedAt: moduleSyncState.startedAt,
      finishedAt: new Date().toISOString(),
      error: message,
      pendingRestarts: toPublicPendingRestarts(),
    }
    moduleSyncState.lastResult = result
    return result
  } finally {
    moduleSyncState.running = false
    moduleSyncState.finishedAt = new Date().toISOString()
  }
}

function queuePendingRestartsFromSyncResult(result, reason) {
  const modules = Array.isArray(result?.modules) ? result.modules : []
  for (const item of modules) {
    if (item && item.pendingRestart && item.id) {
      markModuleRestartPending(item.id, {
        reason,
        pendingVersion: item.installedVersion || item.remoteVersion || '',
        pendingSha256: item.installedSha256 || item.remoteSha256 || '',
        runningVersion: item.runningVersion || '',
        runningSha256: item.runningSha256 || '',
        runningBusy: Boolean(item.runningBusy),
      })
    }
  }
}

function markModuleRestartPending(appId, details = {}) {
  if (!appId) {
    return
  }

  const previous = moduleSyncState.pendingRestarts.get(appId) || {}
  moduleSyncState.pendingRestarts.set(appId, {
    ...previous,
    ...details,
    appId,
    markedAt: previous.markedAt || new Date().toISOString(),
    lastCheckedAt: new Date().toISOString(),
  })
}

async function reconcilePendingModuleRestarts() {
  if (!moduleSyncState.pendingRestarts.size) {
    return
  }

  for (const [appId, pending] of Array.from(moduleSyncState.pendingRestarts.entries())) {
    const automationApp = getAutomationAppById(appId, sharedOptions)
    if (!automationApp) {
      moduleSyncState.pendingRestarts.delete(appId)
      continue
    }

    const health = await requestAutomationAppHealthPayload(automationApp, 700)
    if (!health) {
      recordModuleRestartApplied(appId, pending, 'applied-after-stop')
      moduleSyncState.pendingRestarts.delete(appId)
      continue
    }

    if (isAutomationAppBusy(health)) {
      moduleSyncState.pendingRestarts.set(appId, {
        ...pending,
        lastCheckedAt: new Date().toISOString(),
        runningBusy: true,
      })
      continue
    }

    const launchResult = await launchAutomationApp(appId, { ...sharedOptions, forceUpdate: true })
    if (launchResult.success && !launchResult.updatePending) {
      recordModuleRestartApplied(appId, pending, 'restarted-idle')
      moduleSyncState.pendingRestarts.delete(appId)
      continue
    }

    moduleSyncState.pendingRestarts.set(appId, {
      ...pending,
      lastCheckedAt: new Date().toISOString(),
      lastError: launchResult.error || launchResult.message || 'Pending restart did not complete.',
      runningBusy: Boolean(launchResult.updatePending),
    })
  }
}

function recordModuleRestartApplied(appId, pending, mode) {
  moduleSyncState.appliedRestarts.unshift({
    appId,
    mode,
    pendingVersion: pending?.pendingVersion || '',
    pendingSha256: pending?.pendingSha256 || '',
    runningVersion: pending?.runningVersion || '',
    runningSha256: pending?.runningSha256 || '',
    markedAt: pending?.markedAt || '',
    appliedAt: new Date().toISOString(),
  })
  moduleSyncState.appliedRestarts = moduleSyncState.appliedRestarts.slice(0, 20)
}

function toPublicModuleSyncState() {
  return {
    running: moduleSyncState.running,
    startedAt: moduleSyncState.startedAt,
    finishedAt: moduleSyncState.finishedAt,
    lastReason: moduleSyncState.lastReason,
    lastError: moduleSyncState.lastError,
    lastResult: moduleSyncState.lastResult ? summarizeModuleSyncResult(moduleSyncState.lastResult) : null,
    pendingRestarts: toPublicPendingRestarts(),
    appliedRestarts: moduleSyncState.appliedRestarts,
  }
}

function summarizeModuleSyncResult(result) {
  if (!result || typeof result !== 'object') {
    return null
  }

  return {
    ok: result.ok !== false,
    startedAt: result.startedAt || '',
    finishedAt: result.finishedAt || '',
    checked: Number(result.checked || 0),
    installed: Number(result.installed || 0),
    upToDate: Number(result.upToDate || 0),
    skipped: Number(result.skipped || 0),
    blocked: Number(result.blocked || 0),
    failed: Number(result.failed || 0),
    pendingRestart: Number(result.pendingRestart || 0),
    error: result.error || '',
    modules: Array.isArray(result.modules)
      ? result.modules.map((item) => ({
          id: item.id,
          status: item.status,
          selectedVersion: item.selectedVersion || '',
          remoteVersion: item.remoteVersion || '',
          installedVersion: item.installedVersion || '',
          pendingRestart: Boolean(item.pendingRestart),
          error: item.error || item.message || '',
        }))
      : [],
  }
}

function toPublicPendingRestarts() {
  return Array.from(moduleSyncState.pendingRestarts.values()).map((item) => ({
    appId: item.appId,
    pendingVersion: item.pendingVersion || '',
    pendingSha256: item.pendingSha256 || '',
    runningVersion: item.runningVersion || '',
    runningSha256: item.runningSha256 || '',
    runningBusy: Boolean(item.runningBusy),
    markedAt: item.markedAt || '',
    lastCheckedAt: item.lastCheckedAt || '',
    lastError: item.lastError || '',
  }))
}

function setCorsHeaders(res) {
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS')
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Executor-Token, Authorization')
  res.setHeader('Access-Control-Allow-Private-Network', 'true')
}

function isTrustedScheduleOrigin(value) {
  const rawOrigin = String(value || '').trim()
  if (!rawOrigin) return false
  try {
    const parsed = new URL(rawOrigin)
    const hostname = parsed.hostname.toLowerCase()
    if (hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '::1') {
      return parsed.protocol === 'http:' || parsed.protocol === 'https:'
    }
    return TRUSTED_SCHEDULE_ORIGINS.has(parsed.origin)
  } catch (_error) {
    return false
  }
}

function resolveHelperVersion() {
  const envVersion = String(process.env.TOS_AUTOMATION_HELPER_VERSION || '').trim()
  if (envVersion) {
    return envVersion
  }

  const helperVersionPath = process.env.TOS_AUTOMATION_HELPER_VERSION_FILE
    ? path.resolve(process.env.TOS_AUTOMATION_HELPER_VERSION_FILE)
    : path.resolve(__dirname, '..', 'automation-helper-version.json')
  try {
    const payload = JSON.parse(fs.readFileSync(helperVersionPath, 'utf8'))
    const fileVersion = String(payload.version || '').trim()
    if (fileVersion) {
      return fileVersion
    }
  } catch (_error) {
    // Fall back to legacy registry-derived helper versions for older payloads.
  }

  const versions = loadAutomationAppRegistry(automationAppRoot)
    .map((app) => String(app.version || '').trim())
    .filter(Boolean)
  return versions[0] || ''
}

function sendJson(res, statusCode, payload) {
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
  })
  res.end(JSON.stringify(payload, null, 2))
}

function readJsonBody(req, maximumBytes = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let body = ''
    let receivedBytes = 0
    let tooLarge = false
    req.setEncoding('utf8')
    req.on('data', (chunk) => {
      if (tooLarge) return
      receivedBytes += Buffer.byteLength(chunk, 'utf8')
      if (receivedBytes > maximumBytes) {
        tooLarge = true
        body = ''
        return
      }
      body += chunk
    })
    req.on('end', () => {
      if (tooLarge) {
        reject(Object.assign(new Error('Request body is too large.'), { statusCode: 413 }))
        return
      }
      if (!body.trim()) {
        resolve({})
        return
      }

      try {
        resolve(JSON.parse(body))
      } catch (error) {
        reject(Object.assign(new Error('Invalid JSON request body.'), { statusCode: 400 }))
      }
    })
    req.on('error', reject)
  })
}

function readBooleanParam(value) {
  return value === true || value === 'true' || value === '1'
}

function sendHtml(res, statusCode, html) {
  res.writeHead(statusCode, {
    'Content-Type': 'text/html; charset=utf-8',
  })
  res.end(html)
}

function getPublicAutomationAppUrl(appId) {
  return `http://${host}:${port}/api/apps/${encodeURIComponent(appId)}/proxy`
}

function toPublicAutomationApp(app) {
  return {
    ...app,
    internalPort: app.port,
    internalUrl: app.url,
    port,
    url: getPublicAutomationAppUrl(app.id),
  }
}

function toPublicAutomationResult(result, appId) {
  if (!result || typeof result !== 'object' || !result.appId && !appId) {
    return result
  }
  const resultAppId = result.appId || appId
  return {
    ...result,
    internalUrl: result.url,
    url: getPublicAutomationAppUrl(resultAppId),
  }
}

async function proxyAutomationAppRequest(appId, proxyPath, clientReq, clientRes) {
  let automationApp = getAutomationAppById(appId, sharedOptions)
  if (!automationApp) {
    sendJson(clientRes, 404, {
      ok: false,
      message: `Unknown automation app: ${appId}`,
    })
    return
  }

  if (isHealthProxyPath(proxyPath)) {
    const health = await requestAutomationAppHealthPayload(automationApp, 700)
    if (health) {
      const identityConflict = getAutomationAppIdentityConflict(automationApp, health)
      if (identityConflict) {
        sendJson(clientRes, 200, {
          ok: false,
          appId,
          ...identityConflict,
        })
        return
      }
      const versionMismatch = isRunningAutomationAppOutdated(automationApp, health)
      if (versionMismatch) {
        const runningVersion = readRunningAutomationAppVersion(health)
        sendJson(clientRes, 200, {
          ...health,
          ok: false,
          versionMismatch: true,
          runningVersion,
          expectedVersion: automationApp.version || '',
          message: `检测到旧自动化执行器 ${runningVersion || 'unknown'}，需要切换到 ${automationApp.version || 'latest'}。`,
        })
        return
      }
      sendJson(clientRes, 200, health)
      return
    }

    const tracked = processMap.get(appId)
    const starting = Boolean(tracked && tracked.child && !tracked.child.killed)
    sendJson(clientRes, 200, {
      ok: false,
      appId,
      url: automationApp.url,
      starting,
      message: starting
        ? '执行器正在启动，首次启动可能需要 20-60 秒，请稍等。'
        : '执行器尚未启动。',
    })
    return
  }

  if (!isHealthProxyPath(proxyPath)) {
    const runningHealth = await requestAutomationAppHealthPayload(automationApp, 700)
    const forceUpdate = isRunningAutomationAppOutdated(automationApp, runningHealth)
    const launchResult = await launchAutomationApp(appId, { ...sharedOptions, forceUpdate })
    if (!launchResult.success) {
      sendJson(clientRes, launchResult.code === 'AUTOMATION_APP_PORT_BUSY' ? 409 : 503, {
        ok: false,
        code: launchResult.code,
        appId,
        requestedAppId: launchResult.requestedAppId,
        runningAppId: launchResult.runningAppId,
        port: launchResult.port,
        busy: launchResult.busy,
        activeRunCount: launchResult.activeRunCount,
        activeRun: launchResult.activeRun,
        message: launchResult.error || `Automation app did not start: ${appId}`,
        logPath: launchResult.logPath,
      })
      return
    }
    if (launchResult.updatePending) {
      markModuleRestartPending(appId, launchResult)
      if (forceUpdate) {
        sendJson(clientRes, 409, {
          ok: false,
          code: 'AUTOMATION_MODULE_UPDATE_PENDING',
          message: '旧自动化执行器仍有任务运行，最新模块将在任务结束后接管。请稍后重新执行。',
        })
        return
      }
    }
    automationApp = getAutomationAppById(appId, sharedOptions) || automationApp
    const readyHealth = await requestAutomationAppHealthPayload(automationApp, 700)
    if (!isAutomationAppHealthForApp(automationApp, readyHealth)) {
      const identityConflict = getAutomationAppIdentityConflict(automationApp, readyHealth)
      sendJson(clientRes, 409, {
        ok: false,
        appId,
        ...(identityConflict || {
          code: 'AUTOMATION_APP_NOT_READY',
          requestedAppId: appId,
          message: `Automation app is not ready: ${appId}`,
        }),
      })
      return
    }
  }

  const targetUrl = new URL(automationApp.url)
  const headers = { ...clientReq.headers, host: targetUrl.host }
  delete headers['accept-encoding']

  await new Promise((resolve) => {
    const targetReq = http.request({
      hostname: targetUrl.hostname,
      port: targetUrl.port,
      path: proxyPath || '/',
      method: clientReq.method,
      headers,
    }, (targetRes) => {
      const responseHeaders = {
        ...targetRes.headers,
        'access-control-allow-origin': '*',
        'access-control-allow-methods': 'GET, POST, OPTIONS',
        'access-control-allow-headers': 'Content-Type, X-Executor-Token, Authorization',
        'access-control-allow-private-network': 'true',
      }
      clientRes.writeHead(targetRes.statusCode || 502, responseHeaders)
      targetRes.pipe(clientRes)
      targetRes.on('end', resolve)
      targetRes.on('error', resolve)
    })

    targetReq.on('error', (error) => {
      if (!clientRes.headersSent) {
        const proxyError = formatAutomationProxyErrorMessage(error)
        sendJson(clientRes, 502, {
          ok: false,
          message: proxyError.message,
          reason: proxyError.reason,
          appId,
        })
      } else {
        clientRes.end()
      }
      resolve()
    })

    clientReq.pipe(targetReq)
  })
}

function readRunningAutomationAppVersion(health) {
  return String(
    health?.moduleVersion
    || health?.automationModuleVersion
    || health?.config?.moduleVersion
    || health?.version
    || health?.config?.version
    || '',
  ).trim()
}

function formatAutomationProxyErrorMessage(error) {
  const reason = error instanceof Error ? error.message : String(error || '')
  if (/ECONNRESET|socket hang up|ECONNABORTED|connection reset/i.test(reason)) {
    return {
      reason,
      message: '执行器连接已中断：本机自动化执行器在处理请求时关闭了连接。常见原因是你点击了停止、执行器正在重启或热更新、自动化浏览器被关闭，或执行器进程异常退出。请等待右侧状态刷新；如果任务未完成，重新启动执行器后使用断点续跑继续未完成批次。',
    }
  }
  return {
    reason,
    message: `Automation app proxy failed: ${reason}`,
  }
}

function isHealthProxyPath(proxyPath) {
  const pathname = String(proxyPath || '/').split('?')[0].replace(/\/+$/, '') || '/'
  return pathname === '/health' || pathname === '/api/health'
}

async function getHelperUpdateStatus() {
  try {
    const manifest = await requestJson(installerVersionsUrl)
    const packages = Array.isArray(manifest.packages) ? manifest.packages : []
    const packageInfo = packages.find((item) => item && item.id === helperPackageId)

    if (!packageInfo) {
      return {
        ok: false,
        currentVersion: helperVersion,
        latestVersion: '',
        updateAvailable: false,
        message: `Installer package not found in manifest: ${helperPackageId}`,
      }
    }

    const latestVersion = String(packageInfo.version || manifest.version || '').trim()
    const currentVersion = String(helperVersion || '').trim()
    const updateAvailable = latestVersion
      ? compareVersionStrings(latestVersion, currentVersion) > 0
      : false

    return {
      ok: true,
      currentVersion,
      latestVersion,
      updateAvailable,
      manifestVersion: String(manifest.version || '').trim(),
      manifestUpdatedAt: typeof manifest.manifestUpdatedAt === 'string' ? manifest.manifestUpdatedAt : null,
      downloadUrl: helperInstallerDownloadUrl,
      package: normalizeInstallerPackage(packageInfo),
    }
  } catch (error) {
    return {
      ok: false,
      currentVersion: helperVersion,
      latestVersion: '',
      updateAvailable: false,
      message: error instanceof Error ? error.message : String(error),
    }
  }
}

async function downloadLatestHelperInstaller(status) {
  if (!status.updateAvailable) {
    return {
      success: true,
      downloaded: false,
      opened: false,
      message: 'Current helper is already up to date.',
      status,
    }
  }

  const packageInfo = status.package || {}
  const filename = sanitizeFilename(
    packageInfo.filename
      || packageInfo.defaultFilename
      || `TOS-Automation-Helper-Setup-${status.latestVersion || 'latest'}.exe`,
  )
  const downloadDir = path.join(os.homedir(), 'Downloads')
  const installerPath = path.join(downloadDir, filename)
  const tempPath = `${installerPath}.download`

  try {
    await fs.promises.mkdir(downloadDir, { recursive: true })
    await safeUnlink(tempPath)
    await downloadFile(status.downloadUrl, tempPath)

    if (packageInfo.sha256) {
      const actualSha256 = await hashFile(tempPath)
      if (actualSha256.toLowerCase() !== String(packageInfo.sha256).toLowerCase()) {
        await safeUnlink(tempPath)
        throw new Error('Downloaded installer checksum does not match server manifest.')
      }
    }

    await safeUnlink(installerPath)
    await fs.promises.rename(tempPath, installerPath)
    const opened = openInstaller(installerPath)

    return {
      success: true,
      downloaded: true,
      opened,
      installerPath,
      status,
    }
  } catch (error) {
    await safeUnlink(tempPath)
    return {
      success: false,
      downloaded: false,
      opened: false,
      installerPath,
      error: error instanceof Error ? error.message : String(error),
      status,
    }
  }
}

function normalizeInstallerPackage(packageInfo) {
  return {
    id: String(packageInfo.id || ''),
    label: String(packageInfo.label || ''),
    version: String(packageInfo.version || ''),
    filename: String(packageInfo.filename || ''),
    defaultFilename: String(packageInfo.defaultFilename || ''),
    fileSize: typeof packageInfo.fileSize === 'number' ? packageInfo.fileSize : null,
    sha256: typeof packageInfo.sha256 === 'string' ? packageInfo.sha256 : null,
    updatedAt: typeof packageInfo.updatedAt === 'string' ? packageInfo.updatedAt : null,
  }
}

function requestJson(url, timeoutMs = 8000, redirectCount = 0) {
  return requestText(url, timeoutMs, redirectCount).then((body) => JSON.parse(body))
}

function requestText(url, timeoutMs = 8000, redirectCount = 0) {
  return new Promise((resolve, reject) => {
    if (redirectCount > 5) {
      reject(new Error('Too many redirects while requesting update manifest.'))
      return
    }

    const client = url.startsWith('https:') ? https : http
    const request = client.get(url, { timeout: timeoutMs }, (response) => {
      const statusCode = response.statusCode || 0
      const redirectLocation = response.headers.location

      if (statusCode >= 300 && statusCode < 400 && redirectLocation) {
        response.resume()
        const nextUrl = new URL(redirectLocation, url).toString()
        requestText(nextUrl, timeoutMs, redirectCount + 1).then(resolve, reject)
        return
      }

      if (statusCode < 200 || statusCode >= 300) {
        response.resume()
        reject(new Error(`Request failed with status ${statusCode}.`))
        return
      }

      let body = ''
      response.setEncoding('utf8')
      response.on('data', (chunk) => { body += chunk })
      response.on('end', () => resolve(body))
    })

    request.on('timeout', () => request.destroy(new Error('Request timed out.')))
    request.on('error', reject)
  })
}

function downloadFile(url, targetPath, redirectCount = 0) {
  return new Promise((resolve, reject) => {
    if (redirectCount > 5) {
      reject(new Error('Too many redirects while downloading installer.'))
      return
    }

    const client = url.startsWith('https:') ? https : http
    const request = client.get(url, { timeout: 60000 }, (response) => {
      const statusCode = response.statusCode || 0
      const redirectLocation = response.headers.location

      if (statusCode >= 300 && statusCode < 400 && redirectLocation) {
        response.resume()
        const nextUrl = new URL(redirectLocation, url).toString()
        downloadFile(nextUrl, targetPath, redirectCount + 1).then(resolve, reject)
        return
      }

      if (statusCode < 200 || statusCode >= 300) {
        response.resume()
        reject(new Error(`Installer download failed with status ${statusCode}.`))
        return
      }

      const file = fs.createWriteStream(targetPath)
      response.pipe(file)
      file.on('finish', () => file.close(resolve))
      file.on('error', reject)
    })

    request.on('timeout', () => request.destroy(new Error('Installer download timed out.')))
    request.on('error', reject)
  })
}

async function hashFile(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256')
    const stream = fs.createReadStream(filePath)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('end', () => resolve(hash.digest('hex')))
    stream.on('error', reject)
  })
}

async function safeUnlink(filePath) {
  try {
    await fs.promises.unlink(filePath)
  } catch (error) {
    if (!error || error.code !== 'ENOENT') {
      throw error
    }
  }
}

function openInstaller(installerPath) {
  try {
    if (process.platform === 'win32') {
      const child = spawn('cmd.exe', ['/c', 'start', '', installerPath], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      })
      child.unref()
      return true
    }

    const opener = process.platform === 'darwin' ? 'open' : 'xdg-open'
    const child = spawn(opener, [installerPath], {
      detached: true,
      stdio: 'ignore',
    })
    child.unref()
    return true
  } catch (_error) {
    return false
  }
}

function sanitizeFilename(filename) {
  const value = String(filename || '').trim().replace(/[<>:"/\\|?*\x00-\x1F]/g, '_')
  return value || 'TOS-Automation-Helper-Setup.exe'
}

function compareVersionStrings(left, right) {
  const leftVersion = parseVersion(left)
  const rightVersion = parseVersion(right)
  const mainLength = Math.max(leftVersion.main.length, rightVersion.main.length, 3)

  for (let index = 0; index < mainLength; index += 1) {
    const leftPart = leftVersion.main[index] || 0
    const rightPart = rightVersion.main[index] || 0
    if (leftPart !== rightPart) {
      return leftPart > rightPart ? 1 : -1
    }
  }

  if (leftVersion.pre.length === 0 && rightVersion.pre.length > 0) return 1
  if (leftVersion.pre.length > 0 && rightVersion.pre.length === 0) return -1

  const preLength = Math.max(leftVersion.pre.length, rightVersion.pre.length)
  for (let index = 0; index < preLength; index += 1) {
    const leftPart = leftVersion.pre[index]
    const rightPart = rightVersion.pre[index]
    if (leftPart === undefined && rightPart !== undefined) return -1
    if (leftPart !== undefined && rightPart === undefined) return 1
    if (leftPart === rightPart) continue

    const leftNumber = Number(leftPart)
    const rightNumber = Number(rightPart)
    const leftNumeric = Number.isFinite(leftNumber) && String(leftNumber) === leftPart
    const rightNumeric = Number.isFinite(rightNumber) && String(rightNumber) === rightPart

    if (leftNumeric && rightNumeric) return leftNumber > rightNumber ? 1 : -1
    if (leftNumeric) return -1
    if (rightNumeric) return 1
    return String(leftPart).localeCompare(String(rightPart))
  }

  return 0
}

function parseVersion(version) {
  const normalized = String(version || '')
    .trim()
    .replace(/^v/i, '')
    .split('+')[0]
  const [mainPart = '', prePart = ''] = normalized.split('-', 2)
  const main = mainPart
    .split('.')
    .map((part) => Number(part))
    .map((part) => (Number.isFinite(part) ? part : 0))
  const pre = prePart
    ? prePart.split('.').map((part) => part.trim()).filter(Boolean)
    : []

  return { main, pre }
}

function renderUpdatePanelHtml() {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>TOS 自动化助手更新</title>
  <style>
    :root {
      color-scheme: light;
      --bg: #f4f7fb;
      --surface: #ffffff;
      --border: #dbe5f0;
      --text: #142033;
      --muted: #64748b;
      --primary: #0f766e;
      --primary-soft: #e8fbf7;
      --warning: #b45309;
      --warning-soft: #fff7ed;
      --danger: #b91c1c;
      --danger-soft: #fef2f2;
    }

    * { box-sizing: border-box; }

    body {
      margin: 0;
      min-height: 100vh;
      font-family: "Microsoft YaHei", "Segoe UI", Arial, sans-serif;
      background: var(--bg);
      color: var(--text);
    }

    main {
      width: min(860px, calc(100% - 32px));
      margin: 0 auto;
      padding: 36px 0;
    }

    .panel {
      border: 1px solid var(--border);
      border-radius: 8px;
      background: var(--surface);
      box-shadow: 0 18px 45px rgba(15, 23, 42, 0.08);
      overflow: hidden;
    }

    header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 16px;
      padding: 24px 28px;
      border-bottom: 1px solid var(--border);
      background: #fbfdff;
    }

    h1 {
      margin: 0;
      font-size: 24px;
      letter-spacing: 0;
    }

    .subtitle {
      margin: 8px 0 0;
      color: var(--muted);
      font-size: 14px;
      line-height: 1.7;
    }

    .status-pill {
      flex: 0 0 auto;
      display: inline-flex;
      align-items: center;
      min-height: 34px;
      padding: 0 12px;
      border-radius: 999px;
      background: var(--primary-soft);
      color: var(--primary);
      font-size: 13px;
      font-weight: 700;
      white-space: nowrap;
    }

    .body {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 16px;
      padding: 24px 28px 10px;
    }

    .metric {
      min-height: 92px;
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 16px;
      background: #ffffff;
    }

    .metric span {
      display: block;
      color: var(--muted);
      font-size: 13px;
      font-weight: 700;
    }

    .metric strong {
      display: block;
      margin-top: 10px;
      font-size: 22px;
      line-height: 1.2;
      word-break: break-all;
    }

    .message {
      margin: 6px 28px 0;
      padding: 14px 16px;
      border: 1px solid var(--border);
      border-radius: 8px;
      color: var(--muted);
      background: #f8fafc;
      line-height: 1.7;
      font-size: 14px;
    }

    .message.warning {
      border-color: #fed7aa;
      background: var(--warning-soft);
      color: var(--warning);
    }

    .message.error {
      border-color: #fecaca;
      background: var(--danger-soft);
      color: var(--danger);
    }

    footer {
      display: flex;
      justify-content: flex-end;
      gap: 12px;
      padding: 20px 28px 26px;
    }

    button {
      min-height: 38px;
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 0 16px;
      background: #ffffff;
      color: var(--text);
      font-size: 14px;
      font-weight: 700;
      cursor: pointer;
    }

    button.primary {
      border-color: var(--primary);
      background: var(--primary);
      color: #ffffff;
    }

    button:disabled {
      cursor: not-allowed;
      opacity: 0.55;
    }

    .path {
      margin: 0 28px 24px;
      color: var(--muted);
      font-size: 12px;
      word-break: break-all;
    }

    @media (max-width: 680px) {
      header {
        flex-direction: column;
        align-items: flex-start;
      }

      .body {
        grid-template-columns: 1fr;
      }

      footer {
        flex-direction: column;
      }

      button {
        width: 100%;
      }
    }
  </style>
</head>
<body>
  <main>
    <section class="panel">
      <header>
        <div>
          <h1>TOS 自动化助手更新</h1>
          <p class="subtitle">检查本机网页桥接小助手是否为服务器最新版本，并下载最新版安装包进行覆盖安装。</p>
        </div>
        <span id="statusPill" class="status-pill">正在检查</span>
      </header>
      <div class="body">
        <div class="metric">
          <span>当前版本</span>
          <strong id="currentVersion">-</strong>
        </div>
        <div class="metric">
          <span>服务器最新版本</span>
          <strong id="latestVersion">-</strong>
        </div>
      </div>
      <div id="message" class="message">正在连接服务器版本清单...</div>
      <footer>
        <button id="checkButton" type="button">检查最新版</button>
        <button id="downloadButton" class="primary" type="button" disabled>下载并打开安装包</button>
      </footer>
      <p id="pathText" class="path"></p>
    </section>
  </main>
  <script>
    const currentVersion = document.getElementById('currentVersion')
    const latestVersion = document.getElementById('latestVersion')
    const statusPill = document.getElementById('statusPill')
    const message = document.getElementById('message')
    const checkButton = document.getElementById('checkButton')
    const downloadButton = document.getElementById('downloadButton')
    const pathText = document.getElementById('pathText')
    let lastStatus = null

    async function checkStatus() {
      setBusy(true, '正在检查')
      message.className = 'message'
      message.textContent = '正在连接服务器版本清单...'
      pathText.textContent = ''

      try {
        const response = await fetch('/api/update/status')
        const payload = await response.json()
        lastStatus = payload
        renderStatus(payload)
      } catch (error) {
        statusPill.textContent = '检查失败'
        message.className = 'message error'
        message.textContent = error && error.message ? error.message : String(error)
        downloadButton.disabled = true
      } finally {
        setBusy(false)
      }
    }

    function renderStatus(payload) {
      currentVersion.textContent = formatVersion(payload.currentVersion)
      latestVersion.textContent = formatVersion(payload.latestVersion)

      if (!payload.ok) {
        statusPill.textContent = '无法连接'
        message.className = 'message error'
        message.textContent = payload.message || '无法获取服务器版本清单。'
        downloadButton.disabled = true
        return
      }

      if (payload.updateAvailable) {
        statusPill.textContent = '发现更新'
        message.className = 'message warning'
        message.textContent = '服务器已有最新版小助手。点击“下载并打开安装包”后，安装包会保存到本机下载目录并自动打开，请按安装向导覆盖安装。'
        downloadButton.disabled = false
        return
      }

      statusPill.textContent = '已是最新'
      message.className = 'message'
      message.textContent = '当前小助手版本已经和服务器保持一致。'
      downloadButton.disabled = true
    }

    async function downloadUpdate() {
      if (!lastStatus || !lastStatus.ok || !lastStatus.updateAvailable) {
        return
      }

      setBusy(true, '正在下载')
      message.className = 'message warning'
      message.textContent = '正在下载最新版安装包，请稍候...'
      pathText.textContent = ''

      try {
        const response = await fetch('/api/update/download', { method: 'POST' })
        const payload = await response.json()

        if (!payload.success) {
          throw new Error(payload.error || payload.message || '下载安装包失败。')
        }

        statusPill.textContent = payload.opened ? '已打开安装包' : '下载完成'
        message.className = 'message'
        message.textContent = payload.opened
          ? '安装包已打开，请按安装向导覆盖安装最新小助手。'
          : '安装包已下载，请在下载目录中打开并覆盖安装。'
        pathText.textContent = payload.installerPath ? '保存位置：' + payload.installerPath : ''
      } catch (error) {
        statusPill.textContent = '下载失败'
        message.className = 'message error'
        message.textContent = error && error.message ? error.message : String(error)
      } finally {
        setBusy(false)
      }
    }

    function setBusy(isBusy, label) {
      checkButton.disabled = isBusy
      downloadButton.disabled = isBusy || !lastStatus || !lastStatus.updateAvailable
      if (label) {
        statusPill.textContent = label
      }
    }

    function formatVersion(version) {
      if (!version) return '-'
      return /^v/i.test(version) ? version : 'V' + version
    }

    checkButton.addEventListener('click', checkStatus)
    downloadButton.addEventListener('click', downloadUpdate)
    checkStatus()
  </script>
</body>
</html>`
}

function renderModuleUpdatePanelHtml() {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>TOS 功能模块热更新</title>
  <style>
    :root { color-scheme: light; font-family: "Microsoft YaHei", system-ui, sans-serif; color: #17324d; background: #f3f7f9; }
    body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 24px; box-sizing: border-box; }
    main { width: min(620px, 100%); background: #fff; border: 1px solid #d9e6ea; border-radius: 16px; box-shadow: 0 18px 48px rgba(15, 78, 75, .12); overflow: hidden; }
    header { padding: 24px 28px 18px; border-bottom: 1px solid #e7eff2; }
    h1 { margin: 0; font-size: 23px; }
    p { margin: 8px 0 0; color: #667b8d; line-height: 1.7; }
    section { padding: 24px 28px 28px; }
    .pill { display: inline-flex; padding: 7px 12px; border-radius: 999px; background: #e8f7f3; color: #087f6f; font-weight: 700; }
    .pill.error { background: #fff0f0; color: #c53b3b; }
    .bar { height: 9px; margin: 22px 0; border-radius: 999px; overflow: hidden; background: #e6eff1; }
    .bar span { display: block; width: 35%; height: 100%; border-radius: inherit; background: #13a38e; animation: move 1.2s ease-in-out infinite alternate; }
    .bar.done span { width: 100%; animation: none; }
    .bar.error span { width: 100%; animation: none; background: #e65b5b; }
    #detail { white-space: pre-wrap; word-break: break-word; color: #536a7b; line-height: 1.75; }
    @keyframes move { from { transform: translateX(-25%); } to { transform: translateX(210%); } }
  </style>
</head>
<body>
  <main>
    <header>
      <h1>TOS 功能模块热更新</h1>
      <p>更新由本机小助手执行，不依赖业务网页访问本机端口。此窗口可安全关闭，启动时仍会自动同步。</p>
    </header>
    <section>
      <span id="status" class="pill">正在同步</span>
      <div id="bar" class="bar"><span></span></div>
      <div id="detail">正在读取服务器模块清单并核对本机版本…</div>
    </section>
  </main>
  <script>
    const status = document.getElementById('status')
    const bar = document.getElementById('bar')
    const detail = document.getElementById('detail')
    let finished = false

    function render(payload) {
      if (!payload || payload.running) return
      const result = payload.lastResult || payload
      if (!result || (!result.finishedAt && !result.modules && result.ok !== false)) return
      finished = true
      if (result.ok === false) {
        status.textContent = '同步失败'
        status.className = 'pill error'
        bar.className = 'bar error'
        detail.textContent = result.error || result.message || '功能模块热更新失败，请查看小助手日志。'
        return
      }
      const modules = Array.isArray(result.modules) ? result.modules : []
      const updated = modules.filter(item => /installed|updated|restarted/.test(String(item.status || ''))).length
      const pending = Number(result.pendingRestart || 0)
      status.textContent = pending > 0 ? '更新完成，等待空闲切换' : '更新完成'
      bar.className = 'bar done'
      detail.textContent = '已检查 ' + modules.length + ' 个模块，更新 ' + updated + ' 个。' + (pending > 0 ? '\\n有 ' + pending + ' 个运行中的模块将在任务结束后自动切换。' : '\\n所有模块均已同步到可用状态。')
    }

    async function poll() {
      if (finished) return
      try {
        const response = await fetch('/api/modules/sync-status', { cache: 'no-store' })
        render(await response.json())
      } catch (error) {
        detail.textContent = error && error.message ? error.message : String(error)
      }
      if (!finished) window.setTimeout(poll, 700)
    }
    poll()
  </script>
</body>
</html>`
}

function shutdown() {
  localScheduler.stop()
  trustedDeviceRuntime.stop()
  server.close(() => {
    shutdownAutomationApps(sharedOptions)
    process.exit(0)
  })
}

process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
