const fs = require('fs')
const http = require('http')
const https = require('https')
const path = require('path')
const { spawn } = require('child_process')
const { randomUUID } = require('crypto')

const DEFAULT_POLL_INTERVAL_MS = 15 * 1000
const DEFAULT_EXECUTION_TIMEOUT_MS = 12 * 60 * 60 * 1000
const MAX_SOURCE_FILE_BYTES = 64 * 1024 * 1024

function createLocalAutomationScheduler(options = {}) {
  const userDataDir = path.resolve(String(options.userDataDir || ''))
  const scheduleRoot = path.join(userDataDir, 'automation-schedules')
  const sourceRoot = path.join(scheduleRoot, 'sources')
  const storePath = path.join(scheduleRoot, 'schedules.json')
  const backupStorePath = `${storePath}.bak`
  const pollIntervalMs = Math.max(Number(options.pollIntervalMs || DEFAULT_POLL_INTERVAL_MS), 1000)
  const executionTimeoutMs = Math.max(
    Number(options.executionTimeoutMs || DEFAULT_EXECUTION_TIMEOUT_MS),
    30 * 1000,
  )
  const protectSecret = options.protectSecret || protectSecretWithDpapi
  const unprotectSecret = options.unprotectSecret || unprotectSecretWithDpapi
  const launchAutomationApp = options.launchAutomationApp
  const getAutomationAppById = options.getAutomationAppById
  const sharedOptions = options.sharedOptions || {}
  const now = options.now || (() => new Date())
  let timer = null
  let ticking = false
  let mutation = Promise.resolve()
  let activeScheduleId = ''

  return {
    createSchedule,
    deleteSchedule,
    getStatus,
    listSchedules,
    runNow,
    setEnabled,
    start,
    stop,
    tick,
  }

  async function start() {
    await mutate(async () => {
      ensureStorageDirectories()
      const schedules = readSchedules()
      let changed = false
      for (const schedule of schedules) {
        if (schedule.lastStatus !== 'running') continue
        schedule.lastStatus = 'failed'
        schedule.lastMessage = '小助手上次运行期间退出，任务锁已自动释放。'
        schedule.runningStartedAt = ''
        schedule.runningExecutionId = ''
        schedule.updatedAt = now().toISOString()
        schedule.nextRunAt = schedule.enabled
          ? computeNextRunAt(schedule, now())
          : ''
        changed = true
      }
      if (changed) writeSchedules(schedules)
    })
    if (!timer) {
      timer = setInterval(() => {
        tick().catch(error => console.error(`Local schedule tick failed: ${safeErrorMessage(error)}`))
      }, pollIntervalMs)
      timer.unref?.()
    }
    void tick()
  }

  function stop() {
    if (timer) clearInterval(timer)
    timer = null
  }

  function getStatus() {
    const schedules = readSchedulesSafe()
    return {
      enabled: true,
      running: Boolean(activeScheduleId),
      activeScheduleId,
      scheduleCount: schedules.length,
      enabledScheduleCount: schedules.filter(item => item.enabled).length,
      pollIntervalMs,
      storePath,
    }
  }

  async function listSchedules(automationId = '') {
    const normalizedAutomationId = text(automationId)
    const schedules = readSchedulesSafe()
      .filter(schedule => !normalizedAutomationId || schedule.automationId === normalizedAutomationId)
      .sort(compareSchedules)
    return schedules.map(toPublicSchedule)
  }

  async function createSchedule(input = {}) {
    const prepared = validateScheduleInput(input)
    const credentialCiphertext = await protectSecret(JSON.stringify({
      credentials: prepared.credentials,
      scheduledRunCapabilityToken: prepared.scheduledRunCapabilityToken,
    }))
    return mutate(async () => {
      ensureStorageDirectories()
      const createdAt = now()
      const scheduleId = prepared.scheduleId || randomUUID()
      const sourceFileName = prepared.sourceFileName
      const sourceBuffer = sourceFileName ? decodeSourceFile(prepared.sourceFileBase64) : null
      const sourceFilePath = sourceFileName
        ? path.join(sourceRoot, `${scheduleId}-${sourceFileName}`)
        : ''
      if (sourceBuffer && sourceFilePath) fs.writeFileSync(sourceFilePath, sourceBuffer)
      const schedule = {
        scheduleId,
        automationId: prepared.automationId,
        automationTitle: prepared.automationTitle,
        routePath: prepared.routePath,
        scheduleName: prepared.scheduleName,
        accountKey: prepared.accountKey,
        cadence: prepared.cadence,
        runTime: prepared.runTime,
        weekdays: prepared.weekdays,
        enabled: true,
        appId: prepared.appId,
        executorPath: prepared.executorPath,
        executorToken: prepared.executorToken,
        requestPayload: prepared.requestPayload,
        credentialCiphertext,
        scheduledRun: prepared.scheduledRun,
        sourceFileMode: prepared.sourceFileMode,
        sourceFileName,
        sourceFileType: prepared.sourceFileType,
        sourceFileSize: sourceBuffer?.length || 0,
        sourceFilePath,
        nextRunAt: '',
        lastRunAt: '',
        lastStatus: 'idle',
        lastMessage: '',
        runningStartedAt: '',
        runningExecutionId: '',
        createdAt: createdAt.toISOString(),
        updatedAt: createdAt.toISOString(),
      }
      schedule.nextRunAt = computeNextRunAt(schedule, createdAt)
      const schedules = readSchedules()
      schedules.push(schedule)
      writeSchedules(schedules)
      return toPublicSchedule(schedule)
    })
  }

  async function setEnabled(scheduleId, enabled) {
    return mutate(async () => {
      const schedules = readSchedules()
      const schedule = findSchedule(schedules, scheduleId)
      schedule.enabled = Boolean(enabled)
      schedule.runningStartedAt = ''
      if (schedule.lastStatus === 'running') schedule.lastStatus = 'idle'
      const changedAt = now()
      schedule.updatedAt = changedAt.toISOString()
      schedule.nextRunAt = schedule.enabled ? computeNextRunAt(schedule, changedAt) : ''
      writeSchedules(schedules)
      return toPublicSchedule(schedule)
    })
  }

  async function runNow(scheduleId) {
    const result = await mutate(async () => {
      const schedules = readSchedules()
      const schedule = findSchedule(schedules, scheduleId)
      if (schedule.lastStatus === 'running') return toPublicSchedule(schedule)
      schedule.enabled = true
      schedule.nextRunAt = new Date(now().getTime() - 1000).toISOString()
      schedule.updatedAt = now().toISOString()
      writeSchedules(schedules)
      return toPublicSchedule(schedule)
    })
    void tick()
    return result
  }

  async function deleteSchedule(scheduleId) {
    return mutate(async () => {
      const schedules = readSchedules()
      const schedule = findSchedule(schedules, scheduleId)
      if (schedule.lastStatus === 'running' || activeScheduleId === schedule.scheduleId) {
        throw httpError(409, '正在执行的本机定时任务不能删除。')
      }
      const nextSchedules = schedules.filter(item => item.scheduleId !== schedule.scheduleId)
      writeSchedules(nextSchedules)
      removeFileIfInsideSourceRoot(schedule.sourceFilePath)
      return { ok: true, scheduleId: schedule.scheduleId }
    })
  }

  async function tick() {
    if (ticking) return
    ticking = true
    let claimed = null
    try {
      claimed = await mutate(async () => {
        const schedules = readSchedulesSafe()
        if (schedules.some(schedule => schedule.lastStatus === 'running')) return null
        const current = now()
        const due = schedules
          .filter(schedule => schedule.enabled && schedule.nextRunAt && new Date(schedule.nextRunAt) <= current)
          .sort(compareSchedules)[0]
        if (!due) return null
        due.lastStatus = 'running'
        due.lastMessage = '任务已到点，正在由本机小助手启动自动化。'
        due.runningStartedAt = current.toISOString()
        due.runningExecutionId = randomUUID()
        due.updatedAt = current.toISOString()
        writeSchedules(schedules)
        return { ...due }
      })
      if (!claimed) return
      activeScheduleId = claimed.scheduleId
      let outcome
      try {
        outcome = await executeSchedule(claimed)
      } catch (error) {
        outcome = { ok: false, message: safeErrorMessage(error) || '本机定时任务执行失败。' }
      }
      await mutate(async () => {
        const schedules = readSchedules()
        const current = schedules.find(item => item.scheduleId === claimed.scheduleId)
        if (!current) return
        const finishedAt = now()
        current.lastRunAt = finishedAt.toISOString()
        current.lastStatus = outcome.ok ? 'success' : 'failed'
        current.lastMessage = text(outcome.message)
          || (outcome.ok ? '本机定时任务执行完成。' : '本机定时任务执行失败。')
        current.runningStartedAt = ''
        current.runningExecutionId = ''
        current.updatedAt = finishedAt.toISOString()
        current.nextRunAt = current.enabled ? computeNextRunAt(current, finishedAt) : ''
        writeSchedules(schedules)
      })
    } finally {
      activeScheduleId = ''
      ticking = false
    }
  }

  async function executeSchedule(schedule) {
    if (typeof launchAutomationApp !== 'function' || typeof getAutomationAppById !== 'function') {
      throw new Error('本机小助手缺少自动化启动能力。')
    }
    const decrypted = JSON.parse(await unprotectSecret(schedule.credentialCiphertext))
    const credentials = isPlainObject(decrypted?.credentials) ? decrypted.credentials : decrypted
    const scheduledRunCapabilityToken = text(decrypted?.scheduledRunCapabilityToken)
    const sourceFilePayload = schedule.sourceFilePath || schedule.sourceFileName
      ? {
          fileName: schedule.sourceFileName,
          fileBase64: fs.readFileSync(validateStoredSourcePath(schedule.sourceFilePath)).toString('base64'),
        }
      : {}
    let scheduledContext = null
    if (isPlainObject(schedule.scheduledRun)) {
      if (!scheduledRunCapabilityToken) {
        throw new Error('北京定时任务执行凭证缺失，请删除该计划后重新创建。')
      }
      const registrationResponse = await requestJson(
        buildBackendUrl(schedule.scheduledRun.backendBaseUrl, schedule.scheduledRun.startPath),
        {
          scheduleId: schedule.scheduleId,
          executionId: text(schedule.runningExecutionId) || randomUUID(),
          scheduleName: schedule.scheduleName,
          sourceFileName: schedule.sourceFileName,
          sourceFileType: schedule.sourceFileType || 'application/octet-stream',
          sourceFileBase64: sourceFilePayload.fileBase64 || '',
        },
        '',
        Math.min(executionTimeoutMs, 120000),
        { 'X-TOS-Automation-Schedule-Token': scheduledRunCapabilityToken },
      )
      if (registrationResponse.statusCode < 200 || registrationResponse.statusCode >= 300) {
        throw new Error(readResponseMessage(registrationResponse, '北京未能创建定时任务历史记录。'))
      }
      scheduledContext = normalizeScheduledRunContext(
        registrationResponse.payload,
        schedule.scheduledRun.backendBaseUrl,
      )
    }

    let launchResult = null
    try {
      launchResult = await launchAutomationApp(schedule.appId, sharedOptions)
      if (!launchResult?.success) {
        throw new Error(launchResult?.error || launchResult?.message || `无法启动执行器：${schedule.appId}`)
      }
      const automationApp = getAutomationAppById(schedule.appId, sharedOptions)
      if (!automationApp?.url) throw new Error(`找不到执行器：${schedule.appId}`)
      const requiresVisibleBrowser = Boolean(schedule.scheduledRun?.requireVisibleBrowser)
      const body = {
        ...(isPlainObject(schedule.requestPayload) ? schedule.requestPayload : {}),
        ...sourceFilePayload,
        token: schedule.executorToken,
        headless: requiresVisibleBrowser ? false : true,
        browserMode: 'local',
        scheduledRun: Boolean(scheduledContext),
        requireDesktopUtilityPreflight: Boolean(
          scheduledContext && schedule.requestPayload?.requireDesktopUtilityPreflight !== false
        ),
        scheduledExecutionLogPath: text(launchResult.logPath),
        automationId: schedule.automationId,
        username: text(credentials.username),
        password: String(credentials.password || ''),
        ...(scheduledContext ? {
          backendRunId: scheduledContext.runId,
          batchId: scheduledContext.batchId,
          attemptId: scheduledContext.attemptId,
          resumeMode: 'new',
          checkpoint: scheduledContext.checkpoint,
        } : {}),
      }
      const response = await requestJson(
        new URL(schedule.executorPath, automationApp.url),
        body,
        schedule.executorToken,
        executionTimeoutMs,
      )
      const resultPayload = isPlainObject(response.payload) ? response.payload : {}
      const ok = response.statusCode >= 200 && response.statusCode < 300 && resultPayload.ok !== false
      const message = text(resultPayload.message)
        || text(resultPayload.error)
        || (ok ? '本机定时任务执行完成。' : `执行器返回 HTTP ${response.statusCode}。`)
      return { ok, message }
    } catch (error) {
      if (scheduledContext) {
        await persistScheduledLaunchFailure({
          context: scheduledContext,
          logPath: text(launchResult?.logPath),
          message: safeErrorMessage(error) || '本机定时任务启动失败。',
          now,
          schedule,
        }).catch(checkpointError => {
          console.error(`Failed to persist scheduled launch failure: ${safeErrorMessage(checkpointError)}`)
        })
      }
      throw error
    }
  }

  function mutate(operation) {
    const next = mutation.then(operation, operation)
    mutation = next.then(() => undefined, () => undefined)
    return next
  }

  function ensureStorageDirectories() {
    fs.mkdirSync(sourceRoot, { recursive: true })
  }

  function readSchedulesSafe() {
    try {
      return readSchedules()
    } catch (error) {
      console.error(`Failed to read local schedules: ${safeErrorMessage(error)}`)
      return []
    }
  }

  function readSchedules() {
    ensureStorageDirectories()
    if (!fs.existsSync(storePath)) {
      if (!fs.existsSync(backupStorePath)) return []
      const schedules = readScheduleStore(backupStorePath)
      restoreScheduleStoreFromBackup()
      return schedules
    }
    try {
      return readScheduleStore(storePath)
    } catch (error) {
      if (!fs.existsSync(backupStorePath)) throw error
      const schedules = readScheduleStore(backupStorePath)
      restoreScheduleStoreFromBackup()
      console.warn(`Recovered local schedules from backup: ${safeErrorMessage(error)}`)
      return schedules
    }
  }

  function writeSchedules(schedules) {
    ensureStorageDirectories()
    const temporaryPath = `${storePath}.${process.pid}.tmp`
    try {
      fs.writeFileSync(temporaryPath, JSON.stringify({ version: 1, schedules }, null, 2), 'utf8')
      fs.renameSync(temporaryPath, storePath)
      fs.copyFileSync(storePath, backupStorePath)
    } finally {
      fs.rmSync(temporaryPath, { force: true })
    }
  }

  function readScheduleStore(filePath) {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'))
    if (!parsed || !Array.isArray(parsed.schedules)) {
      throw new Error('本机定时任务配置格式无效。')
    }
    return parsed.schedules
  }

  function restoreScheduleStoreFromBackup() {
    const recoveryPath = `${storePath}.${process.pid}.recovery.tmp`
    try {
      fs.copyFileSync(backupStorePath, recoveryPath)
      fs.renameSync(recoveryPath, storePath)
    } finally {
      fs.rmSync(recoveryPath, { force: true })
    }
  }

  function validateStoredSourcePath(sourceFilePath) {
    const resolved = path.resolve(String(sourceFilePath || ''))
    const relative = path.relative(sourceRoot, resolved)
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
      throw new Error('本机定时任务源文件路径无效。')
    }
    if (!fs.existsSync(resolved)) throw new Error('本机定时任务的 Excel 源文件不存在。')
    return resolved
  }

  function removeFileIfInsideSourceRoot(sourceFilePath) {
    try {
      fs.unlinkSync(validateStoredSourcePath(sourceFilePath))
    } catch (_error) {
      // Missing source files should not block deletion of the schedule record.
    }
  }
}

function validateScheduleInput(input) {
  const automationId = requiredText(input.automationId, '自动化 ID')
  const appId = requiredText(input.appId, '执行器 ID')
  const executorPath = normalizeExecutorPath(input.executorPath)
  const sourceFileMode = normalizeSourceFileMode(input.sourceFileMode)
  const suppliedSourceFileName = text(input.sourceFileName)
  const suppliedSourceFileBase64 = text(input.sourceFileBase64)
  const hasAnySourceFileField = Boolean(suppliedSourceFileName || suppliedSourceFileBase64)
  if (sourceFileMode === 'required' && !hasAnySourceFileField) {
    throw httpError(400, 'Excel 文件不能为空。')
  }
  if (hasAnySourceFileField && (!suppliedSourceFileName || !suppliedSourceFileBase64)) {
    throw httpError(400, 'Excel 文件名和文件内容必须同时提供。')
  }
  const sourceFileName = hasAnySourceFileField ? safeFileName(suppliedSourceFileName) : ''
  const credentials = isPlainObject(input.credentials) ? input.credentials : {}
  if (!text(credentials.username) || !String(credentials.password || '')) {
    throw httpError(400, '创建定时任务前，请先选择已保存的登录账号。')
  }
  const scheduleId = normalizeOptionalScheduleId(input.scheduleId)
  const scheduledRun = normalizeScheduledRun(input.scheduledRun, scheduleId, hasAnySourceFileField)
  return {
    scheduleId,
    automationId,
    automationTitle: text(input.automationTitle) || automationId,
    routePath: normalizeRoutePath(input.routePath),
    scheduleName: text(input.scheduleName) || `${sourceFileName || text(input.automationTitle) || automationId} 定时任务`,
    accountKey: text(input.accountKey) || 'default',
    cadence: input.cadence === 'weekly' ? 'weekly' : 'daily',
    runTime: normalizeRunTime(input.runTime),
    weekdays: normalizeWeekdays(input.weekdays),
    appId,
    executorPath,
    executorToken: text(input.executorToken),
    requestPayload: sanitizeRequestPayload(input.requestPayload),
    credentials: {
      username: text(credentials.username),
      password: String(credentials.password || ''),
    },
    scheduledRun: scheduledRun?.metadata || null,
    scheduledRunCapabilityToken: scheduledRun?.capabilityToken || '',
    sourceFileMode,
    sourceFileName,
    sourceFileType: sourceFileName ? text(input.sourceFileType) || 'application/octet-stream' : '',
    sourceFileBase64: sourceFileName ? suppliedSourceFileBase64 : '',
  }
}

function normalizeSourceFileMode(value) {
  if (value === 'none' || value === 'optional') return value
  return 'required'
}

function decodeSourceFile(base64) {
  const normalized = String(base64 || '').replace(/^data:[^,]+,/, '').replace(/\s+/g, '')
  if (!normalized || !/^[a-z0-9+/]+={0,2}$/i.test(normalized)) {
    throw httpError(400, 'Excel 文件内容不是有效的 Base64。')
  }
  const buffer = Buffer.from(normalized, 'base64')
  if (!buffer.length) throw httpError(400, 'Excel 文件为空。')
  if (buffer.length > MAX_SOURCE_FILE_BYTES) throw httpError(413, 'Excel 文件超过 64 MB。')
  return buffer
}

function sanitizeRequestPayload(value) {
  if (!isPlainObject(value)) return {}
  const cloned = JSON.parse(JSON.stringify(value))
  for (const key of [
    'fileName', 'fileBase64', 'username', 'password', 'token',
    'checkpoint', 'scheduledRun', 'scheduledRunCapabilityToken',
    'backendRunId', 'batchId', 'attemptId',
  ]) delete cloned[key]
  return cloned
}

function toPublicSchedule(schedule) {
  return {
    scheduleId: schedule.scheduleId,
    automationId: schedule.automationId,
    automationTitle: schedule.automationTitle,
    routePath: schedule.routePath,
    scheduleName: schedule.scheduleName,
    accountKey: schedule.accountKey,
    cadence: schedule.cadence,
    runTime: schedule.runTime,
    weekdays: normalizeWeekdays(schedule.weekdays),
    enabled: Boolean(schedule.enabled),
    sourceFileMode: schedule.sourceFileMode || (schedule.sourceFileName ? 'required' : 'none'),
    sourceFileName: schedule.sourceFileName,
    sourceFileType: schedule.sourceFileType,
    sourceFileSize: Number(schedule.sourceFileSize || 0),
    nextRunAt: schedule.nextRunAt || '',
    lastRunAt: schedule.lastRunAt || '',
    lastStatus: schedule.lastStatus || 'idle',
    lastMessage: schedule.lastMessage || '',
    runningStartedAt: schedule.runningStartedAt || '',
    createdAt: schedule.createdAt || '',
    updatedAt: schedule.updatedAt || '',
    visibleBrowser: Boolean(schedule.scheduledRun?.requireVisibleBrowser),
    serverHistoryEnabled: Boolean(schedule.scheduledRun),
  }
}

function computeNextRunAt(schedule, after = new Date()) {
  const [hours, minutes] = normalizeRunTime(schedule.runTime).split(':').map(Number)
  const candidate = new Date(after)
  candidate.setSeconds(0, 0)
  candidate.setHours(hours, minutes, 0, 0)
  if (schedule.cadence !== 'weekly') {
    if (candidate <= after) candidate.setDate(candidate.getDate() + 1)
    return candidate.toISOString()
  }
  const weekdays = new Set(normalizeWeekdays(schedule.weekdays))
  for (let offset = 0; offset <= 7; offset += 1) {
    const next = new Date(candidate)
    next.setDate(candidate.getDate() + offset)
    if (weekdays.has(next.getDay()) && next > after) return next.toISOString()
  }
  candidate.setDate(candidate.getDate() + 7)
  return candidate.toISOString()
}

function normalizeRunTime(value) {
  const matched = text(value).match(/^(\d{1,2}):(\d{2})/)
  if (!matched) return '09:00'
  const hours = Math.max(0, Math.min(23, Number(matched[1]) || 0))
  const minutes = Math.max(0, Math.min(59, Number(matched[2]) || 0))
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`
}

function normalizeWeekdays(value) {
  const weekdays = Array.from(new Set(
    (Array.isArray(value) ? value : [1, 2, 3, 4, 5])
      .map(Number)
      .filter(day => Number.isInteger(day) && day >= 0 && day <= 6),
  )).sort((left, right) => left - right)
  return weekdays.length ? weekdays : [1, 2, 3, 4, 5]
}

function normalizeExecutorPath(value) {
  const normalized = text(value)
  if (!normalized.startsWith('/api/') || normalized.startsWith('//') || normalized.includes('\\')) {
    throw httpError(400, '执行器接口路径无效。')
  }
  return normalized
}

function normalizeRoutePath(value) {
  const normalized = text(value)
  if (!normalized.startsWith('/') || normalized.startsWith('//') || normalized.includes('\\')) {
    throw httpError(400, '自动化页面路径无效。')
  }
  return normalized
}

function safeFileName(value) {
  const normalized = path.basename(text(value)).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim()
  if (!normalized || normalized === '.' || normalized === '..') {
    throw httpError(400, 'Excel 文件名无效。')
  }
  return normalized.slice(0, 180)
}

function findSchedule(schedules, scheduleId) {
  const normalizedId = text(scheduleId)
  const schedule = schedules.find(item => item.scheduleId === normalizedId)
  if (!schedule) throw httpError(404, '本机定时任务不存在。')
  return schedule
}

function compareSchedules(left, right) {
  if (Boolean(left.enabled) !== Boolean(right.enabled)) return left.enabled ? -1 : 1
  return String(left.nextRunAt || '9999').localeCompare(String(right.nextRunAt || '9999'))
}

function requestJson(url, body, token, timeoutMs, additionalHeaders = {}) {
  return new Promise((resolve, reject) => {
    const requestBody = JSON.stringify(body)
    const transport = url.protocol === 'https:' ? https : http
    const request = transport.request({
      hostname: url.hostname,
      port: url.port,
      path: `${url.pathname}${url.search}`,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(requestBody),
        ...(token ? { 'X-Executor-Token': token } : {}),
        ...additionalHeaders,
      },
    }, response => {
      let raw = ''
      response.setEncoding('utf8')
      response.on('data', chunk => {
        if (raw.length < 4 * 1024 * 1024) raw += chunk
      })
      response.on('end', () => {
        let payload = {}
        try { payload = raw ? JSON.parse(raw) : {} } catch (_error) { payload = { message: raw.slice(0, 500) } }
        resolve({ statusCode: response.statusCode || 0, payload })
      })
    })
    request.setTimeout(timeoutMs, () => request.destroy(new Error('本机定时任务执行超时。')))
    request.on('error', reject)
    request.end(requestBody)
  })
}

function normalizeOptionalScheduleId(value) {
  const normalized = text(value)
  if (!normalized) return ''
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/.test(normalized)) {
    throw httpError(400, '定时任务编号无效。')
  }
  return normalized
}

function normalizeScheduledRun(value, scheduleId, hasSourceFile) {
  if (!isPlainObject(value)) return null
  if (!scheduleId || text(value.scheduleId) !== scheduleId) {
    throw httpError(400, '北京定时任务执行凭证与计划编号不匹配。')
  }
  if (!hasSourceFile) throw httpError(400, '北京定时任务必须绑定 Excel 文件。')
  let backendBaseUrl
  try {
    backendBaseUrl = new URL(requiredText(value.backendBaseUrl, '北京后端地址')).toString().replace(/\/+$/, '')
  } catch (_error) {
    throw httpError(400, '北京后端地址无效。')
  }
  if (!/^https?:\/\//i.test(backendBaseUrl)) throw httpError(400, '北京后端地址只支持 HTTP(S)。')
  const startPath = requiredText(value.startPath, '北京定时任务接口')
  if (!startPath.startsWith('/api/automation-executor/') || !startPath.endsWith('/scheduled-runs')) {
    throw httpError(400, '北京定时任务接口路径不受信任。')
  }
  return {
    capabilityToken: requiredText(value.capabilityToken, '北京定时任务执行凭证'),
    metadata: {
      backendBaseUrl,
      startPath,
      capabilityExpiresAt: text(value.capabilityExpiresAt),
      requireVisibleBrowser: value.requireVisibleBrowser !== false,
    },
  }
}

function normalizeScheduledRunContext(payload, backendBaseUrl) {
  const runId = text(payload?.run?.runId || payload?.run?.run_id)
  const batchId = text(payload?.batch?.batchId || payload?.batch?.batch_id)
  const attemptId = text(payload?.attempt?.attemptId || payload?.attempt?.attempt_id)
  const checkpointPath = text(payload?.attempt?.checkpointPath)
  const checkpointToken = text(payload?.attempt?.checkpointToken)
  if (!runId || !batchId || !attemptId || !checkpointPath || !checkpointToken) {
    throw new Error('北京定时任务历史记录响应不完整。')
  }
  return {
    runId,
    batchId,
    attemptId,
    checkpoint: {
      enabled: true,
      backendBaseUrl,
      checkpointPath,
      checkpointToken,
      batchId,
      attemptId,
      runId,
      mode: 'new',
      snapshot: payload?.batch?.checkpoint || null,
    },
  }
}

async function persistScheduledLaunchFailure({ context, logPath, message, now, schedule }) {
  const files = []
  const logContent = readBoundedLogTail(logPath)
  if (logContent) {
    files.push({
      fileRole: 'execution_log',
      fileName: `${schedule.scheduleId}-${text(schedule.runningExecutionId) || 'execution'}-launcher.log`,
      contentType: 'text/plain; charset=utf-8',
      contentBase64: Buffer.from(logContent, 'utf8').toString('base64'),
    })
  }
  const response = await requestJson(
    buildBackendUrl(context.checkpoint.backendBaseUrl, context.checkpoint.checkpointPath),
    {
      runId: context.runId,
      attemptId: context.attemptId,
      mode: 'new',
      status: 'failed',
      message,
      checkpoint: {
        automationId: schedule.automationId,
        batchId: context.batchId,
        attemptId: context.attemptId,
        runId: context.runId,
        mode: 'new',
        status: 'failed',
        message,
        totalCount: 0,
        completedCount: 0,
        failedCount: 0,
        pendingCount: 0,
        items: [],
        updatedAt: now().toISOString(),
      },
      result: { ok: false, message, phase: 'launcher-preflight' },
      files,
    },
    '',
    120000,
    { 'X-TOS-Automation-Checkpoint-Token': context.checkpoint.checkpointToken },
  )
  if (response.statusCode < 200 || response.statusCode >= 300) {
    throw new Error(readResponseMessage(response, '北京未能保存定时任务启动失败记录。'))
  }
}

function readResponseMessage(response, fallback) {
  return text(response?.payload?.detail)
    || text(response?.payload?.message)
    || `${fallback}（HTTP ${Number(response?.statusCode || 0)}）`
}

function readBoundedLogTail(logPath) {
  const normalized = text(logPath)
  if (!normalized || !fs.existsSync(normalized)) return ''
  const maximumBytes = 2 * 1024 * 1024
  const size = fs.statSync(normalized).size
  const start = Math.max(0, size - maximumBytes)
  const descriptor = fs.openSync(normalized, 'r')
  try {
    const buffer = Buffer.alloc(size - start)
    fs.readSync(descriptor, buffer, 0, buffer.length, start)
    return buffer.toString('utf8')
  } finally {
    fs.closeSync(descriptor)
  }
}

function buildBackendUrl(backendBaseUrl, endpointPath) {
  return new URL(`${String(backendBaseUrl || '').replace(/\/+$/, '')}${endpointPath}`)
}

function protectSecretWithDpapi(plaintext) {
  return runDpapiPowerShell('protect', String(plaintext || ''))
}

function unprotectSecretWithDpapi(ciphertext) {
  return runDpapiPowerShell('unprotect', String(ciphertext || ''))
}

function runDpapiPowerShell(mode, input) {
  if (process.platform !== 'win32') {
    return Promise.reject(new Error('本机定时任务凭据加密仅支持 Windows。'))
  }
  const preamble = "$ErrorActionPreference='Stop';Add-Type -AssemblyName System.Security;[Console]::InputEncoding=[System.Text.UTF8Encoding]::new($false);[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false);"
  const script = mode === 'protect'
    ? `${preamble}$value=[Console]::In.ReadToEnd();$bytes=[System.Text.Encoding]::UTF8.GetBytes($value);$result=[System.Security.Cryptography.ProtectedData]::Protect($bytes,$null,[System.Security.Cryptography.DataProtectionScope]::CurrentUser);[Console]::Out.Write([System.Convert]::ToBase64String($result))`
    : `${preamble}$value=[Console]::In.ReadToEnd();$bytes=[System.Convert]::FromBase64String($value);$result=[System.Security.Cryptography.ProtectedData]::Unprotect($bytes,$null,[System.Security.Cryptography.DataProtectionScope]::CurrentUser);[Console]::Out.Write([System.Text.Encoding]::UTF8.GetString($result))`
  return new Promise((resolve, reject) => {
    const child = spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', chunk => { stdout += chunk })
    child.stderr.on('data', chunk => { if (stderr.length < 4096) stderr += chunk })
    child.on('error', reject)
    child.on('close', code => {
      if (code === 0 && stdout.trim()) resolve(stdout.trim())
      else reject(new Error(`Windows 凭据加密失败${stderr.trim() ? `：${stderr.trim()}` : '。'}`))
    })
    child.stdin.end(input)
  })
}

function requiredText(value, label) {
  const normalized = text(value)
  if (!normalized) throw httpError(400, `${label}不能为空。`)
  return normalized
}

function text(value) {
  return String(value ?? '').trim()
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function httpError(statusCode, message) {
  return Object.assign(new Error(message), { statusCode })
}

function safeErrorMessage(error) {
  return error instanceof Error ? error.message : String(error || '')
}

module.exports = {
  computeNextRunAt,
  createLocalAutomationScheduler,
  normalizeRunTime,
  normalizeWeekdays,
  protectSecretWithDpapi,
  unprotectSecretWithDpapi,
}
