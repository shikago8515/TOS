import type { AutomationScheduledRunRegistration } from './webAutomationApi'

export type LocalAutomationScheduleCadence = 'daily' | 'weekly'
export type LocalAutomationScheduleRunStatus = 'idle' | 'running' | 'success' | 'failed'
export type LocalAutomationScheduleFileRequirement = 'required' | 'optional' | 'none'

export interface LocalAutomationSchedule {
  scheduleId: string
  automationId: string
  automationTitle: string
  routePath: string
  scheduleName: string
  accountKey: string
  cadence: LocalAutomationScheduleCadence
  runTime: string
  weekdays: number[]
  enabled: boolean
  sourceFileMode: LocalAutomationScheduleFileRequirement
  sourceFileName: string
  sourceFileType: string
  sourceFileSize: number
  nextRunAt: string
  lastRunAt: string
  lastStatus: LocalAutomationScheduleRunStatus
  lastMessage: string
  runningStartedAt: string
  createdAt: string
  updatedAt: string
}

export interface LocalAutomationScheduleInput {
  scheduleId?: string
  automationId: string
  automationTitle: string
  routePath: string
  scheduleName: string
  accountKey?: string
  cadence: LocalAutomationScheduleCadence
  runTime: string
  weekdays?: number[]
  sourceFileMode?: LocalAutomationScheduleFileRequirement
  sourceFile?: File | null
  appId: string
  executorPath: string
  executorToken?: string
  requestPayload?: Record<string, unknown>
  credentials: { username: string; password: string }
  scheduledRun?: AutomationScheduledRunRegistration | null
}

export interface LocalAutomationScheduleBooleanConfigurationField {
  key: string
  label: string
  description?: string
  activeText?: string
  inactiveText?: string
}

const launcherBaseUrl = 'http://127.0.0.1:3210'

export function computeLocalAutomationNextRunAt(
  schedule: Pick<LocalAutomationSchedule, 'cadence' | 'runTime' | 'weekdays'>,
  after: Date = new Date(),
): string {
  const [hours, minutes] = normalizeRunTime(schedule.runTime).split(':').map(Number)
  const selectedWeekdays = normalizeWeekdays(schedule.weekdays)
  const candidate = new Date(after)
  candidate.setSeconds(0, 0)

  for (let dayOffset = 0; dayOffset <= 8; dayOffset += 1) {
    const next = new Date(candidate)
    next.setDate(candidate.getDate() + dayOffset)
    next.setHours(hours, minutes, 0, 0)
    if (next.getTime() <= after.getTime()) continue
    if (schedule.cadence === 'weekly' && !selectedWeekdays.includes(next.getDay())) continue
    return next.toISOString()
  }

  const fallback = new Date(after)
  fallback.setDate(fallback.getDate() + 1)
  fallback.setHours(hours, minutes, 0, 0)
  return fallback.toISOString()
}

export function describeLocalAutomationSchedule(
  schedule: Pick<LocalAutomationSchedule, 'cadence' | 'runTime' | 'weekdays'>,
): string {
  const runTime = normalizeRunTime(schedule.runTime)
  if (schedule.cadence === 'daily') return `每天 ${runTime}`
  const weekdayLabels = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']
  const labels = normalizeWeekdays(schedule.weekdays).map(day => weekdayLabels[day]).join('、')
  return `${labels || '未选择星期'} ${runTime}`
}

export async function saveLocalAutomationSchedule(
  input: LocalAutomationScheduleInput,
): Promise<LocalAutomationSchedule> {
  const body = await buildLocalAutomationScheduleRequestBody(input)
  const payload = await requestLocalScheduler<{ schedule?: LocalAutomationSchedule }>('/api/schedules', {
    method: 'POST',
    body,
    timeoutMs: 120_000,
  })
  if (!payload.schedule) throw new Error('小助手没有返回定时任务记录。')
  return payload.schedule
}

export async function buildLocalAutomationScheduleRequestBody(
  input: LocalAutomationScheduleInput,
): Promise<Record<string, unknown>> {
  const sourceFileMode = input.sourceFileMode || 'required'
  const sourceFile = sourceFileMode === 'none' ? null : input.sourceFile || null
  if (sourceFileMode === 'required' && !sourceFile) {
    throw new Error('请选择本次定时任务使用的 Excel 文件。')
  }
  const sourceFilePayload = sourceFile
    ? {
        sourceFileName: sourceFile.name,
        sourceFileType: sourceFile.type || 'application/octet-stream',
        sourceFileBase64: await fileToBase64(sourceFile),
      }
    : {}
  return {
    scheduleId: input.scheduleId || '',
    automationId: input.automationId,
    automationTitle: input.automationTitle,
    routePath: input.routePath,
    scheduleName: input.scheduleName,
    accountKey: input.accountKey || 'default',
    cadence: input.cadence,
    runTime: normalizeRunTime(input.runTime),
    weekdays: normalizeWeekdays(input.weekdays),
    appId: input.appId,
    executorPath: input.executorPath,
    executorToken: input.executorToken || '',
    requestPayload: input.requestPayload || {},
    credentials: input.credentials,
    scheduledRun: input.scheduledRun || null,
    sourceFileMode,
    ...sourceFilePayload,
  }
}

export function buildLocalAutomationScheduleRequestPayload(
  configuration: Record<string, unknown>,
  booleanFields: Array<Pick<LocalAutomationScheduleBooleanConfigurationField, 'key'>>,
  booleanValues: Record<string, boolean>,
): Record<string, unknown> {
  const payload = { ...configuration }
  for (const field of booleanFields) {
    const key = String(field.key || '').trim()
    if (!key || key === '__proto__' || key === 'prototype' || key === 'constructor') continue
    payload[key] = Boolean(booleanValues[key])
  }
  return payload
}

export async function listLocalAutomationSchedules(
  automationId = '',
): Promise<LocalAutomationSchedule[]> {
  const query = automationId ? `?automationId=${encodeURIComponent(automationId)}` : ''
  const payload = await requestLocalScheduler<{ schedules?: LocalAutomationSchedule[] }>(`/api/schedules${query}`)
  return Array.isArray(payload.schedules) ? payload.schedules : []
}

export async function deleteLocalAutomationSchedule(scheduleId: string): Promise<void> {
  await requestLocalScheduler(`/api/schedules/${encodeURIComponent(scheduleId)}`, { method: 'DELETE' })
}

export async function setLocalAutomationScheduleEnabled(
  scheduleId: string,
  enabled: boolean,
): Promise<LocalAutomationSchedule | null> {
  const payload = await requestLocalScheduler<{ schedule?: LocalAutomationSchedule }>(
    `/api/schedules/${encodeURIComponent(scheduleId)}`,
    { method: 'PATCH', body: { enabled } },
  )
  return payload.schedule || null
}

export async function requestLocalAutomationScheduleRunNow(
  scheduleId: string,
): Promise<LocalAutomationSchedule | null> {
  const payload = await requestLocalScheduler<{ schedule?: LocalAutomationSchedule }>(
    `/api/schedules/${encodeURIComponent(scheduleId)}/run-now`,
    { method: 'POST', body: {} },
  )
  return payload.schedule || null
}

async function requestLocalScheduler<T extends Record<string, unknown> = Record<string, unknown>>(
  pathname: string,
  options: { method?: string; body?: Record<string, unknown>; timeoutMs?: number } = {},
): Promise<T> {
  const controller = new AbortController()
  const timeout = window.setTimeout(() => controller.abort(), options.timeoutMs || 15_000)
  try {
    const response = await fetch(`${launcherBaseUrl}${pathname}`, {
      method: options.method || 'GET',
      headers: options.body ? { 'Content-Type': 'application/json' } : undefined,
      body: options.body ? JSON.stringify(options.body) : undefined,
      signal: controller.signal,
    })
    const raw = await response.text()
    let payload: Record<string, unknown> = {}
    try { payload = raw ? JSON.parse(raw) as Record<string, unknown> : {} } catch { payload = {} }
    if (!response.ok) {
      if (response.status === 404) {
        throw new Error('当前本机小助手版本不支持定时任务，请安装最新版本后重试。')
      }
      throw new Error(String(payload.message || `本机小助手请求失败（HTTP ${response.status}）。`))
    }
    return payload as T
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') {
      throw new Error('连接本机小助手超时，请确认 TOS 自动化助手已安装并保持运行。')
    }
    if (error instanceof TypeError) {
      throw new Error('无法连接本机小助手，请安装或启动 TOS 自动化助手。')
    }
    throw error
  } finally {
    window.clearTimeout(timeout)
  }
}

function normalizeRunTime(value: string): string {
  const matched = String(value || '').trim().match(/^(\d{1,2}):(\d{2})/)
  if (!matched) return '09:00'
  const hours = Math.max(0, Math.min(23, Number(matched[1]) || 0))
  const minutes = Math.max(0, Math.min(59, Number(matched[2]) || 0))
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`
}

function normalizeWeekdays(value: number[] | undefined): number[] {
  const weekdays = Array.from(new Set(
    (Array.isArray(value) ? value : [1, 2, 3, 4, 5])
      .map(day => Number(day))
      .filter(day => Number.isInteger(day) && day >= 0 && day <= 6),
  )).sort((left, right) => left - right)
  return weekdays.length ? weekdays : [1, 2, 3, 4, 5]
}

async function fileToBase64(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer())
  const chunkSize = 0x8000
  let binary = ''
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize))
  }
  return window.btoa(binary)
}
