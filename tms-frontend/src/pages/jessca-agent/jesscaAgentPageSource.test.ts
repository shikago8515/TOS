import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

function readPageSource(): string {
  return readFileSync(new URL('./JesscaAgentPage.vue', import.meta.url), 'utf8')
}

describe('JesscaAgentPage source', () => {
  it('renders the local validation workflow with explicit plan confirmation', () => {
    const source = readPageSource()

    expect(source).toContain('生成计划')
    expect(source).toContain('确认执行')
    expect(source).toContain('返回原 Invoice 核对')
    expect(source).toContain('目标说明')
    expect(source).toContain('发票文件')
    expect(source).toContain('参考表文件')
    expect(source).toContain('TC INV PDF')
    expect(source).toContain('blocked')
    expect(source).toContain('awaiting_confirmation')
    expect(source).toContain('running')
    expect(source).toContain('下载结果')
  })

  it('uses only the Agent API boundary and keeps confirmation credentials out of persistence', () => {
    const source = readPageSource()

    expect(source).toContain("from './jesscaAgentApi'")
    expect(source).not.toContain('fetch(')
    expect(source).not.toContain('/api/chat')
    expect(source).not.toContain('localStorage.setItem')
    expect(source).not.toMatch(/savePersistedRunId\([^)]*confirmationToken/u)
    expect(source).not.toMatch(/onMounted\([^)]*confirm/u)
  })

  it('shows the exact planned action and selected filenames before confirmation', () => {
    const source = readPageSource()

    expect(source).toContain('run.plan.action')
    expect(source).toContain('selectedFileNames')
    expect(source).toContain('buildJesscaAgentConfirmationFileNames')
  })

  it('guards planning, overlapping polling, and busy uploads at the page boundary', () => {
    const source = readPageSource()

    expect(source).toContain('canGeneratePlan(pageState.value)')
    expect(source).toContain('requestCoordinator.beginPolling')
    expect(source).toContain('requestCoordinator.isCurrent(ticket)')
    expect(source).toContain('requestCoordinator.dispose()')
    expect(source).toContain('pageDisposed = true')
    expect(source).toContain('requestCoordinator.invalidate()')
    expect(source).toContain('savePersistedRunId(window.localStorage, null)')
    expect(source).toContain("'agent-upload--busy': busy")
    expect(source).toContain('最多20个')
  })

  it('recovers the latest Run and exposes a fallback after a planning failure', () => {
    const source = readPageSource()

    expect(source).toContain('planningFailed')
    expect(source).toContain('recoverJesscaAgentPlanFailure')
    expect(source).toContain('getRun: getJesscaAgentRun')
    expect(source).toContain('showInvoiceFallback')
    expect(source).toContain('clearJesscaAgentConfirmation(pageState.value)')
    expect(source).toContain('!planningFailed.value && canGeneratePlan(pageState.value)')
    expect(source).toContain('!planningFailed.value && canConfirmRun(pageState.value)')
    expect(source).toContain('canConfirmExistingRun')
  })
})
