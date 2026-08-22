import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const workspaceSource = readFileSync(
  new URL('./components/PackingListAutoDownloadWorkspace/index.vue', import.meta.url),
  'utf8',
)

describe('inspection report filter payload', () => {
  it('keeps factory and optional filters across batch creation, execution, and resume', () => {
    expect(workspaceSource).toContain("if (selectedFactories.value.length === 0)")
    expect(workspaceSource).toContain('factories: currentFactories')
    expect(workspaceSource).toContain('factories: resolvedFactories')
    expect(workspaceSource).toContain('filterFields: resolvedFilterFields')
    expect(workspaceSource).toContain('resolvedFactories = source.factories')
    expect(workspaceSource).toContain('resolvedFilterFields = source.filterFields')
    expect(workspaceSource).toContain('dateFilterMode: batchContext.dateFilterMode')
  })

  it('restores and downloads the generated result workbook from the completed local run', () => {
    expect(workspaceSource).toContain('v-if="resultExcelDownload"')
    expect(workspaceSource).toContain("text('下载结果 Excel')")
    expect(workspaceSource).toContain('toLocalExecutorRun(executorHealth.value?.lastRun)')
    expect(workspaceSource).toContain('getExecutorArtifactDownloadUrls(candidate)')
    expect(workspaceSource).toContain('function buildResultExcelDownloadFileName')
    expect(workspaceSource).toContain('async function downloadResultExcel(): Promise<void>')
  })
})
