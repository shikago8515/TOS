export const DEFAULT_TICKET_OWNER_NOTIFICATION_EMAIL = 'lupen_lu@dg.luenthai.com'

const NOTIFICATION_EMAIL_PATTERN = /^[^@\s]+@[^@\s]+\.[^@\s]+$/

export function normalizeTicketOwnerNotificationEmail(value: string): string {
  return String(value || '').trim()
}

export function isValidTicketOwnerNotificationEmail(value: string): boolean {
  const email = normalizeTicketOwnerNotificationEmail(value)
  return email.length <= 320 && NOTIFICATION_EMAIL_PATTERN.test(email)
}
