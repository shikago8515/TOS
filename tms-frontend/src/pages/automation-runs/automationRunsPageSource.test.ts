import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

function readPageSource(): string {
  return readFileSync(new URL('./AutomationRunsPage.vue', import.meta.url), 'utf8')
}

describe('AutomationRunsPage source', () => {
  it('reads archive records, details, deletes, and file downloads from the remote backend', () => {
    const source = readPageSource()

    expect(source).toContain("const automationRunsBackendTarget = 'remote' as const")
    expect(source).toContain('backendTarget: automationRunsBackendTarget')
    expect(source).toContain('fetchAutomationRunDetail(run.runId, { backendTarget: automationRunsBackendTarget })')
    expect(source).toContain('deleteAutomationRunRecord(run.runId, { backendTarget: automationRunsBackendTarget })')
    expect(source).toContain(':backend-target="automationRunsBackendTarget"')
  })

  it('drops stale list and detail responses instead of mixing runs and files', () => {
    const source = readPageSource()

    expect(source).toContain('let runsRequestSequence = 0')
    expect(source).toContain('let detailRequestSequence = 0')
    expect(source).toContain('requestSequence !== runsRequestSequence')
    expect(source).toContain('requestSequence !== detailRequestSequence')
    expect(source).toContain('selectedRun.value?.runId !== run.runId')
    expect(source).toContain('function clearSelectedRun(): void')
  })
})
