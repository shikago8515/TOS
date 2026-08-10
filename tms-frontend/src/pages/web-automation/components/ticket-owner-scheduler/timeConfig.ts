const SCHEDULE_TIME_PATTERN = /^(\d{1,2}):(\d{2})(?::\d{0,2})?$/

export function normalizeTicketOwnerRunTime(
  value: unknown,
  fallback = '09:00',
): string {
  return parseScheduleTime(value) || parseScheduleTime(fallback) || '09:00'
}

function parseScheduleTime(value: unknown): string {
  const match = String(value ?? '').trim().match(SCHEDULE_TIME_PATTERN)
  if (!match) return ''

  const hours = Number(match[1])
  const minutes = Number(match[2])
  if (!Number.isInteger(hours) || hours < 0 || hours > 23) return ''
  if (!Number.isInteger(minutes) || minutes < 0 || minutes > 59) return ''
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`
}
