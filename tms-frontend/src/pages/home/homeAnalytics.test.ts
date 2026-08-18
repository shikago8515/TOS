import { describe, expect, it } from 'vitest'

import {
  buildHomeCoverageSummary,
  buildHomeModulePerformance,
  buildHomePersonPerformance,
  buildHomeRecommendationInsights,
  buildHomeTrendBuckets,
  filterHomeActivities,
  formatHomeDuration,
  summarizeHomeActivities,
  type HomeAnalyticsActivity,
} from './homeAnalytics'

function activity(overrides: Partial<HomeAnalyticsActivity> = {}): HomeAnalyticsActivity {
  return {
    id: 'activity-1',
    moduleId: 'shipping-automation',
    source: 'automation',
    sourceLabel: '自动化记录',
    personId: 'jessica',
    personLabel: 'Jessica',
    moduleLabel: 'VENT',
    path: '/web-automation/scenarios/shipping-automation',
    status: 'success',
    statusLabel: '成功',
    message: '',
    createdAt: '2026-08-09T02:00:00Z',
    durationMs: 60_000,
    ...overrides,
  }
}

describe('homeAnalytics', () => {
  const now = new Date('2026-08-10T02:00:00Z')

  it('filters the loaded records without inventing missing history', () => {
    const records = [
      activity(),
      activity({ id: 'local', source: 'local', createdAt: '2026-08-08T02:00:00Z' }),
      activity({ id: 'old', createdAt: '2026-07-01T02:00:00Z' }),
      activity({ id: 'failed', status: 'failed', createdAt: '2026-08-09T03:00:00Z' }),
    ]

    expect(filterHomeActivities(records, {
      rangeDays: 7,
      source: 'automation',
      status: 'attention',
      personId: 'all',
    }, now).map((record) => record.id)).toEqual(['failed'])
  })

  it('calculates success rate only from completed records', () => {
    const summary = summarizeHomeActivities([
      activity(),
      activity({ id: 'failed', status: 'failed' }),
      activity({ id: 'running', status: 'running' }),
    ])

    expect(summary).toMatchObject({
      total: 3,
      success: 1,
      failed: 1,
      running: 1,
      successRate: 0.5,
      activePeople: 1,
      activeModules: 1,
    })
  })

  it('treats the 30-day dashboard option as the current Beijing calendar month and filters modules', () => {
    const records = [
      activity({ id: 'month-start', createdAt: '2026-07-31T16:00:00Z' }),
      activity({ id: 'previous-month', createdAt: '2026-07-25T02:00:00Z' }),
      activity({ id: 'other-module', moduleId: 'jane-bom-summary', createdAt: '2026-08-02T02:00:00Z' }),
    ]

    expect(filterHomeActivities(records, {
      rangeDays: 30,
      source: 'all',
      status: 'all',
      personId: 'all',
      moduleId: 'shipping-automation',
    }, now).map((record) => record.id)).toEqual(['month-start'])
  })

  it('builds trend buckets from the timestamps actually loaded', () => {
    const buckets = buildHomeTrendBuckets([
      activity({ createdAt: '2026-08-09T02:00:00Z' }),
      activity({ id: 'failed', status: 'failed', createdAt: '2026-08-09T04:00:00Z' }),
    ], 7, false, now)

    expect(buckets).toHaveLength(7)
    expect(buckets.reduce((total, bucket) => total + bucket.total, 0)).toBe(2)
    expect(buckets.reduce((total, bucket) => total + bucket.failed, 0)).toBe(1)
  })

  it('ranks modules by observed executions and derives health from statuses', () => {
    const rows = buildHomeModulePerformance([
      activity(),
      activity({ id: 'second' }),
      activity({
        id: 'other',
        moduleId: 'jane-bom-summary',
        moduleLabel: 'BOM汇总',
        personId: 'jane',
        personLabel: 'Jane',
        status: 'failed',
      }),
    ])

    expect(rows[0]).toMatchObject({
      moduleId: 'shipping-automation',
      total: 2,
      successRate: 1,
      health: 'healthy',
    })
    expect(rows[1]).toMatchObject({
      moduleId: 'jane-bom-summary',
      total: 1,
      successRate: 0,
      health: 'attention',
    })
  })

  it('keeps unconfigured value metrics explicit instead of deriving savings', () => {
    const rows = buildHomeModulePerformance([activity()])
    const coverage = buildHomeCoverageSummary(rows, ['shipping-automation', 'jane-bom-summary'])
    const insights = buildHomeRecommendationInsights(summarizeHomeActivities([activity()]), rows, coverage)

    expect(coverage).toEqual({ configured: 2, active: 1, healthy: 1, attention: 0, inactive: 1 })
    expect(insights.at(-1)?.kind).toBe('baseline')
    expect(formatHomeDuration(null, false)).toBe('--')
    expect(formatHomeDuration(0, false)).toBe('0s')
  })

  it('counts only valid Beijing calendar dates as active days', () => {
    const people = buildHomePersonPerformance([
      activity(),
      activity({ id: 'invalid-date', createdAt: 'invalid' }),
    ], [{
      id: 'jessica',
      name: 'Jessica',
      initial: 'J',
      path: '/',
      availableModules: 1,
    }])

    expect(people[0]?.activeDays).toBe(1)
  })
})
