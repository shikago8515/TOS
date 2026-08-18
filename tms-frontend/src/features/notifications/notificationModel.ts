import type {
  MarkAllNotificationsReadResponse,
  PersonalNotification,
  PersonalNotificationCategory,
  PersonalNotificationFeed,
  PersonalNotificationSeverity,
} from './notificationTypes'

const notificationCategories = new Set<PersonalNotificationCategory>([
  'FILE',
  'TASK',
  'SECURITY',
  'SYSTEM',
])

const notificationSeverities = new Set<PersonalNotificationSeverity>([
  'INFO',
  'SUCCESS',
  'WARNING',
  'ERROR',
])

export function normalizePersonalNotificationFeed(value: unknown): PersonalNotificationFeed {
  const record = asRecord(value)
  const rawItems = Array.isArray(record.items) ? record.items : []
  return {
    items: rawItems.map(normalizePersonalNotification).filter((item): item is PersonalNotification => item !== null),
    unreadCount: normalizeNonNegativeInteger(record.unreadCount),
    hasMore: record.hasMore === true,
    nextCursor: readText(record.nextCursor),
  }
}

export function normalizeMarkAllNotificationsReadResponse(
  value: unknown,
): MarkAllNotificationsReadResponse {
  return {
    markedReadCount: normalizeNonNegativeInteger(asRecord(value).markedReadCount),
  }
}

export function isSafeNotificationActionPath(value: string): boolean {
  const normalized = value.trim()
  return normalized.startsWith('/')
    && !normalized.startsWith('//')
    && !normalized.includes('\\')
    && !hasAsciiControlCharacter(normalized)
}

export function formatNotificationTime(
  occurredAt: string,
  now = new Date(),
  locale = 'zh-CN',
): string {
  const occurred = new Date(occurredAt)
  if (!Number.isFinite(occurred.getTime())) return '时间未知'

  const elapsedMs = Math.max(0, now.getTime() - occurred.getTime())
  const elapsedMinutes = Math.floor(elapsedMs / 60_000)
  if (elapsedMinutes < 1) return '刚刚'
  if (elapsedMinutes < 60) return `${elapsedMinutes} 分钟前`

  const elapsedHours = Math.floor(elapsedMinutes / 60)
  if (elapsedHours < 24) return `${elapsedHours} 小时前`

  const sameYear = occurred.getFullYear() === now.getFullYear()
  return new Intl.DateTimeFormat(locale, {
    month: '2-digit',
    day: '2-digit',
    ...(sameYear ? {} : { year: 'numeric' as const }),
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(occurred)
}

export function notificationIconName(notification: PersonalNotification): string {
  if (notification.severity === 'ERROR' || notification.severity === 'WARNING') return 'alert-circle'
  if (notification.category === 'FILE') return 'files'
  if (notification.category === 'SECURITY') return 'shield-check'
  if (notification.category === 'TASK') return 'check-circle'
  return 'bell'
}

export function notificationCategoryLabel(category: PersonalNotificationCategory): string {
  if (category === 'FILE') return '文件动态'
  if (category === 'TASK') return '任务动态'
  if (category === 'SECURITY') return '账号安全'
  return '系统消息'
}

function normalizePersonalNotification(value: unknown): PersonalNotification | null {
  const record = asRecord(value)
  const id = readText(record.id)
  const title = readText(record.title)
  const message = readText(record.message)
  if (!id || !title || !message) return null

  const rawCategory = readText(record.category).toUpperCase() as PersonalNotificationCategory
  const rawSeverity = readText(record.severity).toUpperCase() as PersonalNotificationSeverity
  const rawActionPath = readText(record.actionPath)
  return {
    id,
    category: notificationCategories.has(rawCategory) ? rawCategory : 'SYSTEM',
    severity: notificationSeverities.has(rawSeverity) ? rawSeverity : 'INFO',
    title,
    message,
    actionPath: isSafeNotificationActionPath(rawActionPath) ? rawActionPath : '',
    sourceType: readText(record.sourceType),
    sourceId: readText(record.sourceId),
    occurredAt: normalizeInstant(record.occurredAt),
    readAt: normalizeOptionalInstant(record.readAt),
  }
}

function normalizeInstant(value: unknown): string {
  const text = readText(value)
  return Number.isFinite(new Date(text).getTime()) ? text : ''
}

function normalizeOptionalInstant(value: unknown): string {
  const text = readText(value)
  if (!text) return ''
  return Number.isFinite(new Date(text).getTime()) ? text : ''
}

function normalizeNonNegativeInteger(value: unknown): number {
  const normalized = Math.trunc(Number(value))
  return Number.isFinite(normalized) && normalized > 0 ? normalized : 0
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {}
}

function readText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function hasAsciiControlCharacter(value: string): boolean {
  return [...value].some((character) => {
    const codePoint = character.codePointAt(0) ?? 0
    return codePoint <= 31 || codePoint === 127
  })
}
