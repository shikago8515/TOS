import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

function readWorkspaceSource(): string {
  return readFileSync(new URL('./index.vue', import.meta.url), 'utf8')
}

describe('inspection report browser login startup', () => {
  it('keeps browser login clickable and starts the local executor before login', () => {
    const source = readWorkspaceSource()

    expect(source).toContain(':extra-action-disabled="sessionPreparing"')
    expect(source).not.toContain(':extra-action-disabled="sessionPreparing || !executorHealth?.ok"')
    expect(source).toContain('if (!await ensureReady() || !executorSessionLoginUrl.value)')
    expect(source).toContain('const executorReady = await waitForExecutorHealthReady(30_000)')
    expect(source).toContain('primeLocalAutomationLauncherBoot()')
    expect(source).toContain("'连接助手后检查登录状态'")
    expect(source).toContain("'当前无法读取本机会话；连接助手后会自动检查，不代表登录已经失效。'")
  })

  it('forwards the scoped checkpoint capability returned by the attempt endpoint', () => {
    const source = readWorkspaceSource()

    expect(source).toContain("checkpointPath: batchContext.attempt.checkpointPath || ''")
    expect(source).toContain("checkpointToken: batchContext.attempt.checkpointToken || ''")
    expect(source).toContain('attempt: PackingListBatchAttempt')
  })
})
