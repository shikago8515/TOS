import { describe, expect, it } from 'vitest'

import type { AutomationRunFileRecord } from './webAutomationApi'
import { buildPersistedAutomationRunFileUrlMap } from './persistedAutomationArtifacts'

function storedFile(
  id: number,
  fileRole: string,
  originalFilename: string,
): AutomationRunFileRecord {
  return {
    id,
    runId: 'run-1',
    fileRole,
    bucket: 'tos-automation',
    objectKey: `runs/run-1/${originalFilename}`,
    originalFilename,
    contentType: 'application/octet-stream',
    fileSize: 128,
    sha256: 'sha256',
    createdAt: '2026-08-26T00:00:00Z',
    downloadPath: `/api/automation/run-files/${id}/download`,
  }
}

describe('buildPersistedAutomationRunFileUrlMap', () => {
  it('builds current-result URLs from the backend that persisted the run files', async () => {
    const urls = await buildPersistedAutomationRunFileUrlMap([
      storedFile(41, 'result_excel', 'result.xlsx'),
      storedFile(42, 'failed_rows_excel', 'failed.xlsx'),
    ], {
      backendBaseUrl: 'https://server.example/tos/desktop-api/',
    })

    expect(urls).toEqual({
      result_excel: 'https://server.example/tos/desktop-api/api/automation/run-files/41/download',
      failed_rows_excel: 'https://server.example/tos/desktop-api/api/automation/run-files/42/download',
    })
  })

  it('ignores incomplete records instead of replacing a working executor URL with an empty link', async () => {
    const incomplete = {
      ...storedFile(43, 'result_excel', 'result.xlsx'),
      downloadPath: '   ',
    }

    await expect(buildPersistedAutomationRunFileUrlMap([incomplete])).resolves.toEqual({})
  })
})
