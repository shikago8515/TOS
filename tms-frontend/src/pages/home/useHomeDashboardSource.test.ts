import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

function readDashboardSource(): string {
  return readFileSync(new URL('./composables/useHomeDashboard.ts', import.meta.url), 'utf8')
}

function readHomeSource(path: string): string {
  return readFileSync(new URL(path, import.meta.url), 'utf8')
}

describe('useHomeDashboard source', () => {
  it('loads the complete dashboard from the Java insight API only', () => {
    const source = readDashboardSource()

    expect(source).toContain('fetchHomeDashboard')
    expect(source).not.toContain('fetchAutomationRunsFromDownloadCenter')
    expect(source).not.toContain('fetchPersistedProcessHistoryRecords')
    expect(source).not.toContain('loadModuleHistory')
    expect(source).not.toContain('localStorage')
  })

  it('refreshes cached home tabs on activation without double loading the first mount', () => {
    const source = readDashboardSource()

    expect(source).toContain('onActivated')
    expect(source).toContain('hasLoadedOnce')
    expect(source).toContain('if (hasLoadedOnce.value)')
  })

  it('requeries Java when a page filter changes', () => {
    const source = readDashboardSource()

    expect(source).toContain('watch([rangeDays, personFilter, moduleFilter]')
    expect(source).toContain('personId: personFilter.value')
    expect(source).toContain('moduleId: moduleFilter.value')
  })

  it('passes the selected period into KPI and personnel copy', () => {
    const pageSource = readHomeSource('./HomePage.vue')
    const kpiSource = readHomeSource('./components/KpiSummary.vue')
    const peopleSource = readHomeSource('./components/HomePeopleLiveBoard.vue')

    expect(pageSource.match(/:range-label="rangeLabel"/g)?.length).toBeGreaterThanOrEqual(2)
    expect(kpiSource).toContain("t('periodRuns', { range: rangeLabel })")
    expect(kpiSource).toContain("t('periodSuccess', { range: rangeLabel })")
    expect(kpiSource).toContain("t('periodFailed', { range: rangeLabel })")
    expect(peopleSource).toContain("t('peopleActivityTitle', { range: rangeLabel })")
    expect(peopleSource).toContain("t('peopleIdle', { range: rangeLabel })")
  })
})
