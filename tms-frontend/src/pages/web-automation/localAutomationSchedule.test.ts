import { describe, expect, it } from 'vitest'
import {
  computeLocalAutomationNextRunAt,
  describeLocalAutomationSchedule,
} from './localAutomationSchedule'

describe('localAutomationSchedule', () => {
  it('moves a passed daily time to the next local day', () => {
    const after = new Date(2026, 7, 21, 10, 30, 0)
    const next = new Date(computeLocalAutomationNextRunAt({
      cadence: 'daily',
      runTime: '09:15',
      weekdays: [1, 2, 3, 4, 5],
    }, after))

    expect(next.getFullYear()).toBe(2026)
    expect(next.getMonth()).toBe(7)
    expect(next.getDate()).toBe(22)
    expect(next.getHours()).toBe(9)
    expect(next.getMinutes()).toBe(15)
  })

  it('selects the next configured weekday', () => {
    const friday = new Date(2026, 7, 21, 10, 30, 0)
    const next = new Date(computeLocalAutomationNextRunAt({
      cadence: 'weekly',
      runTime: '08:00',
      weekdays: [1, 3],
    }, friday))

    expect(next.getDay()).toBe(1)
    expect(next.getDate()).toBe(24)
    expect(next.getHours()).toBe(8)
  })

  it('describes daily and weekly plans in user-facing language', () => {
    expect(describeLocalAutomationSchedule({
      cadence: 'daily',
      runTime: '7:05',
      weekdays: [],
    })).toBe('每天 07:05')
    expect(describeLocalAutomationSchedule({
      cadence: 'weekly',
      runTime: '18:30',
      weekdays: [1, 5],
    })).toBe('周一、周五 18:30')
  })
})
