import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const workspaceFiles = [
  '../../pages/shipping-automation/components/ShippingAutomationWorkspace.vue',
  '../../pages/xinlongtai-shipping-automation/components/XinlongtaiShippingAutomationWorkspace.vue',
]
const panelFile = './ShippingPdfReconciliationPanel.vue'

function readSource(relativePath: string): string {
  return readFileSync(resolve(fileURLToPath(new URL('.', import.meta.url)), relativePath), 'utf8')
}

describe('shipping PDF reconciliation page integration', () => {
  it.each(workspaceFiles)('keeps reconciliation as a post-run page integration in %s', (relativePath) => {
    const source = readSource(relativePath)
    const executorResponseIndex = source.indexOf('const raw = await res.text()')
    const reconciliationIndex = source.indexOf('await runAutomaticPdfReconciliation(j')

    expect(source).toContain('<ShippingPdfReconciliationPanel')
    expect(source).toMatch(/class="sa-card__ft sa-artifacts"[\s\S]*?<ShippingPdfReconciliationPanel/u)
    expect(source).toContain('自动化执行完成，正在核对结果，请稍后。')
    expect(source).toContain('panel.beginAutomaticPreparation({')
    expect(source).toContain('panel.failAutomaticPreparation(')
    expect(source).not.toContain('updateShippingArtifactLinks(j)')
    expect(source).toContain('resultExcelFileName: reconciliationOutcome.output_file')
    expect(source).toContain("title: '执行完成'")
    expect(source).toContain('const fullChainCompleted = res.ok')
    expect(source).toContain("fileRole: 'result_excel'")
    expect(source).toContain(
      "const hasFinalResultWorkbook = additionalFiles.some((file) => file.fileRole === 'result_excel')",
    )
    expect(source).toContain("!hasFinalResultWorkbook || file.fileRole !== 'result_excel'")
    expect(source).toContain('mergeAutomationRunFileContents(')
    expect(source).toContain('requireAll: true')
    expect(source).toContain('expectedPdfCount: declaredPdfCount || previewArtifacts.length')
    expect(source).toContain('cachedExecutorFiles.push(...reconciliation.archiveFiles)')
    expect(source).toContain('shouldRunAutomaticShippingPdfReconciliation({')
    expect(source).toContain('const previewPdfArtifactCount = j ? collectPreviewPdfArchiveFiles(j).length : 0')
    expect(source).toContain('if (j && shouldRunPdfReconciliation)')
    expect(source).not.toContain('if (res.ok && j?.ok && j?.shipmentScanOpened)')
    expect(source).toContain('&& Boolean(j?.ok)')
    expect(executorResponseIndex).toBeGreaterThan(0)
    expect(reconciliationIndex).toBeGreaterThan(executorResponseIndex)
  })

  it('does not change the two existing executor business actions', () => {
    const ventSource = readSource(workspaceFiles[0]!)
    const xinlongtaiSource = readSource(workspaceFiles[1]!)

    expect(ventSource).toContain("shipmentScanAction: 'assign-equipment-id'")
    expect(xinlongtaiSource).toContain("shipmentScanAction: 'remove-change-equipment-id'")
  })

  it('opens the manual upload workflow in a shared modal and also opens it for automatic runs', () => {
    const source = readSource(panelFile)

    expect(source).toContain('class="spr-trigger"')
    expect(source).toContain('<Teleport to="body">')
    expect(source).toContain('role="dialog"')
    expect(source).toContain('aria-modal="true"')
    expect(source).toContain('dialogOpen.value = true')
    expect(source).toContain('function beginAutomaticPreparation(')
    expect(source).toContain('function failAutomaticPreparation(')
    expect(source).toContain('@drop.prevent.stop="handleExcelDrop"')
    expect(source).toContain('@drop.prevent.stop="handlePdfDrop"')
    expect(source).toContain('removeManualPdf(index)')
    expect(source).toContain('v-for="(file, index) in manualPdfFiles"')
    expect(source).toContain("text('上传 Packing List PDF（可多选）')")
    expect(source).toContain('Shipment Number、Invoice Number、Total Quantity、Total Cartons 与 Ex-Factory Date')
    expect(source).toContain('请勿上传 TC INV 或 Commercial Invoice')
    expect(source).toContain("}, 'manual')")
    expect(source).toContain('downloadShippingPdfReconciliationResult(')
    expect(source).not.toContain(':href="result.downloadUrl"')
  })
})
