import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

function readSource(relativePath: string): string {
  return readFileSync(new URL(relativePath, import.meta.url), 'utf8')
}

describe('automation artifact archiving source contracts', () => {
  it.each([
    '../shipping-automation/components/ShippingAutomationWorkspace.vue',
    '../xinlongtai-shipping-automation/components/XinlongtaiShippingAutomationWorkspace.vue',
    '../tc-inv-automation/components/TcInvAutomationWorkspace.vue',
    '../xo-tc-inv-automation/components/XoTcInvAutomationWorkspace.vue',
    '../shipping-automation-2/components/ShippingAutomation2Workspace.vue',
    '../infornexus-auto-add/components/InfornexusAutoAddWorkspace.vue',
    '../po-auto-download/components/PoAutoDownloadWorkspace.vue',
    '../sample-automation/components/SampleAutomationWorkspace.vue',
  ])('embeds local executor file bytes only for a module that was missing cloud archiving: %s', (relativePath) => {
    const source = readSource(relativePath)

    expect(source).toContain("import { attachAutomationRunFileContents } from '../../web-automation/automationRunFileContent'")
    expect(source).toContain('await attachAutomationRunFileContents(')
  })

  it.each([
    './WebAutomationScenarioPage.vue',
    '../packing-list-auto-download/components/PackingListAutoDownloadWorkspace.vue',
    '../inspection-report-auto-download/components/PackingListAutoDownloadWorkspace/index.vue',
    '../packing-list-dispatch-automation/components/PackingListAutoDownloadWorkspace.vue',
  ])('does not alter an existing working archive chain: %s', (relativePath) => {
    expect(readSource(relativePath)).not.toContain('attachAutomationRunFileContents')
  })

  it('reads persisted failed workbooks through the authenticated binary transport', () => {
    const source = readSource('./WebAutomationScenarioPage.vue')

    expect(source).toContain("requestBackendBlob(file.downloadPath, 'remote')")
    expect(source).not.toContain('const url = await buildAutomationRunFileDownloadUrl(file)')
  })

  it.each([
    '../tc-inv-automation/components/TcInvAutomationWorkspace.vue',
    '../xo-tc-inv-automation/components/XoTcInvAutomationWorkspace.vue',
  ])('adds every executor Preview PDF to the run file list: %s', (relativePath) => {
    const source = readSource(relativePath)

    expect(source).toContain('u.previewPdfFiles')
    expect(source).toContain("'preview_pdf'")
    expect(source).toContain("contentType: 'application/pdf'")
  })
})
