import { describe, expect, it } from 'vitest'
import {
  DEFAULT_TICKET_OWNER_NOTIFICATION_EMAIL,
  isValidTicketOwnerNotificationEmail,
  normalizeTicketOwnerNotificationEmail,
} from './emailConfig'

describe('ticket owner notification email config', () => {
  it('keeps the current recipient as a valid upgrade default', () => {
    expect(isValidTicketOwnerNotificationEmail(DEFAULT_TICKET_OWNER_NOTIFICATION_EMAIL)).toBe(true)
  })

  it('normalizes surrounding whitespace before validation', () => {
    expect(normalizeTicketOwnerNotificationEmail('  reports@example.com  ')).toBe('reports@example.com')
    expect(isValidTicketOwnerNotificationEmail('  reports@example.com  ')).toBe(true)
  })

  it('rejects missing or malformed addresses', () => {
    expect(isValidTicketOwnerNotificationEmail('')).toBe(false)
    expect(isValidTicketOwnerNotificationEmail('reports.example.com')).toBe(false)
  })
})
