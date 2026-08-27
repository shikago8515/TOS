import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const currentResultWorkspaces = [
  '../po-auto-download/components/PoAutoDownloadWorkspace.vue',
  '../sample-automation/components/SampleAutomationWorkspace.vue',
  '../tc-inv-automation/components/TcInvAutomationWorkspace.vue',
  '../xo-tc-inv-automation/components/XoTcInvAutomationWorkspace.vue',
  '../inspection-report-auto-download/components/PackingListAutoDownloadWorkspace/index.vue',
  '../packing-list-dispatch-automation/components/PackingListAutoDownloadWorkspace.vue',
]

describe('automation current-result persistence wiring', () => {
  it.each(currentResultWorkspaces)('uses persisted run files for current result links in %s', (relativePath) => {
    const source = readFileSync(new URL(relativePath, import.meta.url), 'utf8')

    expect(source).toContain('buildPersistedAutomationRunFileUrlMap')
    expect(source).toContain('persistedFileUrls')
    expect(source).toContain("persistedFileUrls.result_excel")
  })
})
