import type { IdentityAdminDevice } from '../../api/identityAdminApi'
import { tosRoleCodes } from '../../../domain/accessControl'
import type { IdentityUser } from '../../../features/auth/authTypes'
import type { MonitorAutomaticAnalysis, MonitorUserTelemetrySummary } from './runMonitorTypes'

export interface UserMonitorScope {
  userId: string
  conversationId: string
  workspaceId: string
  deviceId: string
  dateFrom: string
  dateTo: string
}

export type UserMonitorHistoryMode = 'push' | 'replace'

export function monitorDirectoryTenantId(
  user: Pick<IdentityUser, 'tenantId' | 'roleCodes'> | null | undefined,
): string | undefined {
  if (user?.roleCodes.includes(tosRoleCodes.platformAdmin)) return undefined
  return user?.tenantId.trim() || undefined
}

export function userMonitorHistoryMode(previousUserId: string, nextUserId: string): UserMonitorHistoryMode {
  return previousUserId === nextUserId ? 'replace' : 'push'
}

export function defaultMonitorDates(now = new Date()): Pick<UserMonitorScope, 'dateFrom' | 'dateTo'> {
  const end = new Date(now)
  const start = new Date(now)
  start.setDate(start.getDate() - 6)
  return { dateFrom: localDate(start), dateTo: localDate(end) }
}

export function scopeFromQuery(
  query: Record<string, unknown>,
  now = new Date(),
): UserMonitorScope {
  const dates = defaultMonitorDates(now)
  return {
    userId: queryText(query.userId),
    conversationId: queryText(query.conversationId),
    workspaceId: queryText(query.workspaceId) || queryText(query.workspace),
    deviceId: queryText(query.deviceId) || queryText(query.device),
    dateFrom: validDate(queryText(query.dateFrom)) || dates.dateFrom,
    dateTo: validDate(queryText(query.dateTo)) || dates.dateTo,
  }
}

export function scopeQuery(scope: UserMonitorScope): Record<string, string> {
  return {
    mode: 'users',
    ...(scope.userId ? { userId: scope.userId } : {}),
    ...(scope.conversationId ? { conversationId: scope.conversationId } : {}),
    ...(scope.workspaceId ? { workspaceId: scope.workspaceId } : {}),
    ...(scope.deviceId ? { deviceId: scope.deviceId } : {}),
    dateFrom: scope.dateFrom,
    dateTo: scope.dateTo,
  }
}

export function isDeviceRecentlySeen(
  device: Pick<IdentityAdminDevice, 'status' | 'lastSeenAt'>,
  now = Date.now(),
  recentWindowMs = 5 * 60_000,
): boolean {
  if (device.status.toUpperCase() !== 'ACTIVE') return false
  const seenAt = Date.parse(device.lastSeenAt)
  return Number.isFinite(seenAt) && now - seenAt <= recentWindowMs && seenAt <= now + 60_000
}

export function devicePresenceLabel(devices: IdentityAdminDevice[], now = Date.now()): string {
  if (devices.some((device) => isDeviceRecentlySeen(device, now))) return '最近活跃'
  if (devices.some((device) => device.status.toUpperCase() === 'ACTIVE')) return '已绑定'
  return devices.length ? '已撤销' : '未绑定'
}

export function telemetryByUser(analysis: MonitorAutomaticAnalysis | null): Map<string, MonitorUserTelemetrySummary> {
  return new Map((analysis?.userSummaries || []).map((item) => [item.userId, item]))
}

export function formatMonitorTime(value: string): string {
  if (!value) return '暂无运行'
  const parsed = new Date(value)
  if (Number.isNaN(parsed.getTime())) return value
  return new Intl.DateTimeFormat('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(parsed)
}

export function analysisSuggestion(
  analysis: MonitorAutomaticAnalysis | null,
  devices: Array<Pick<IdentityAdminDevice, 'status'>> = [],
): string {
  if (!analysis || analysis.totalRuns === 0) {
    if (devices.some((device) => device.status.toUpperCase() === 'ACTIVE')) {
      return '账号已绑定小助手。诊断会话请求日志时会实时校验唯一在线证据通道；只有在线且范围匹配时，才读取当前绑定会话之后的运行时日志。'
    }
    return '当前范围内还没有结构化运行遥测，可先确认小助手已绑定并完成一次任务。'
  }
  if (analysis.failureRuns === 0) return '所选范围内没有发现需要关注的技术错误，建议保持观察。'
  const top = analysis.topFailureModules[0]
  return top
    ? `优先检查 ${top.moduleId}：最近出现 ${top.count} 次异常。需要本机日志时，请填写用途后发起审计取证。`
    : '存在失败运行，建议先查看最近异常的运行时间线，再按需申请本机日志证据。'
}

function localDate(value: Date): string {
  const year = value.getFullYear()
  const month = String(value.getMonth() + 1).padStart(2, '0')
  const day = String(value.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

function validDate(value: string): string {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : ''
}

function queryText(value: unknown): string {
  if (Array.isArray(value)) return typeof value[0] === 'string' ? value[0].trim() : ''
  return typeof value === 'string' ? value.trim() : ''
}
