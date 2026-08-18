import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

function readDashboardSource(): string {
  return readFileSync(new URL('./composables/useHomeDashboard.ts', import.meta.url), 'utf8')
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
})
