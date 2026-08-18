import { describe, expect, it } from 'vitest'

import { escapeHomeCsvCell, formatActivityTime, isBeijingToday } from './composables/useHomeDashboard'

describe('home dashboard Beijing time', () => {
  const now = new Date('2026-07-10T02:00:00Z')

  it('treats backend UTC timestamps without a timezone suffix as UTC', () => {
    expect(formatActivityTime('2026-07-10T01:12:00', false, '未知时间', now)).toBe('09:12')
  })

  it('uses the Beijing calendar day for today activity totals', () => {
    expect(isBeijingToday('2026-07-09T17:30:00', now)).toBe(true)
    expect(isBeijingToday('2026-07-09T15:59:59', now)).toBe(false)
  })
})

describe('home dashboard report export', () => {
  it('quotes CSV values and neutralizes spreadsheet formulas', () => {
    expect(escapeHomeCsvCell('=SUM(A1:A2)')).toBe('"\'=SUM(A1:A2)"')
    expect(escapeHomeCsvCell('A "quoted" value')).toBe('"A ""quoted"" value"')
  })
})
