import { describe, expect, it } from 'vitest'

import { summarizeHomeValueBaseline } from './homeValueBaseline'

describe('homeValueBaseline', () => {
  it('reconciles the first-phase workbook totals', () => {
    const summary = summarizeHomeValueBaseline()

    expect(summary.totalProjects).toBe(20)
    expect(summary.configuredProjects).toBe(20)
    expect(summary.monthlyManualHours).toBeCloseTo(294.6)
    expect(summary.monthlyAutomatedHours).toBeCloseTo(12.4)
    expect(summary.monthlySavedHours).toBeCloseTo(282.2)
    expect(summary.annualSavedHours).toBeCloseTo(3386.4)
    expect(summary.reductionRate).toBeCloseTo(0.9579, 4)
    expect(summary.coverageRate).toBe(1)
  })

  it('supports business-owner and module baseline filters without inventing missing values', () => {
    expect(summarizeHomeValueBaseline({ personId: 'jane' }).monthlySavedHours).toBeCloseTo(124.5)
    expect(summarizeHomeValueBaseline({ moduleId: 'jessca' }).monthlySavedHours).toBeCloseTo(7.75)
    expect(summarizeHomeValueBaseline({ moduleId: 'not-configured' })).toMatchObject({
      available: false,
      configuredProjects: 0,
      totalProjects: 0,
    })
  })
})
