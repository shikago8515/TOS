import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

describe('packing list checkpoint capability forwarding', () => {
  it('passes the attempt capability to the desktop executor', () => {
    const source = readFileSync(new URL('./components/PackingListAutoDownloadWorkspace.vue', import.meta.url), 'utf8')

    expect(source).toContain("checkpointPath: batchContext.attempt.checkpointPath || ''")
    expect(source).toContain("checkpointToken: batchContext.attempt.checkpointToken || ''")
    expect(source).toContain('attempt: PackingListBatchAttempt')
  })
})
