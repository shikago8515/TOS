import { describe, expect, it } from 'vitest'
import { normalizeTicketOwnerRunTime } from './timeConfig'

describe('normalizeTicketOwnerRunTime', () => {
  it('normalizes MySQL TIME strings returned through Python timedelta', () => {
    expect(normalizeTicketOwnerRunTime('2:00:')).toBe('02:00')
    expect(normalizeTicketOwnerRunTime('2:00:00')).toBe('02:00')
  })

  it('preserves valid unchanged schedule times', () => {
    expect(normalizeTicketOwnerRunTime('02:00')).toBe('02:00')
    expect(normalizeTicketOwnerRunTime('23:59:00')).toBe('23:59')
  })

  it('uses a valid fallback for malformed values', () => {
    expect(normalizeTicketOwnerRunTime('25:00')).toBe('09:00')
    expect(normalizeTicketOwnerRunTime('', '08:30')).toBe('08:30')
  })
})
