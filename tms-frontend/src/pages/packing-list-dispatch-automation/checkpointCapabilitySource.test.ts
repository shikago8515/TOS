import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

describe('packing list dispatch checkpoint capability forwarding', () => {
  it('pins the attempt and executor checkpoint to the same backend authority', () => {
    const source = readFileSync(new URL('./components/PackingListAutoDownloadWorkspace.vue', import.meta.url), 'utf8')

    expect(source).toContain("checkpointPath: batchContext.attempt.checkpointPath || ''")
    expect(source).toContain("checkpointToken: batchContext.attempt.checkpointToken || ''")
    expect(source).toContain("getAutomationCheckpointStorageBackendBaseUrl('packing-list-dispatch-automation')")
    expect(source).toContain('backendBaseUrl,')
    expect(source).toContain('attempt: PackingListBatchAttempt')
  })
})
