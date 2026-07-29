import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

const sourceFiles = [
  'pages/automation-templates/AutomationTemplatesPage.vue',
  'pages/eric/EricPage.vue',
  'pages/infornexus-auto-add/components/InfornexusAutoAddWorkspace.vue',
  'pages/inspection-report-auto-download/components/PackingListAutoDownloadWorkspace/index.vue',
  'pages/inspection-report-auto-download/components/PackingListAutoDownloadWorkspace/PackingListExcelUpload.vue',
  'pages/jane/JanePage.vue',
  'pages/jane-bom-compare/JaneBomComparePage.vue',
  'pages/jane-bom-summary/JaneBomSummaryPage.vue',
  'pages/jane-finished-goods-merge/JaneFinishedGoodsMergePage.vue',
  'pages/jane-outbound-compare/JaneOutboundComparePage.vue',
  'pages/jason-result-set-excel/JasonResultSetExcelPage.vue',
  'pages/packing-list-auto-download/components/PackingListAutoDownloadWorkspace.vue',
  'pages/packing-list-dispatch-automation/components/PackingListAutoDownloadWorkspace.vue',
  'pages/po-auto-download/components/PoAutoDownloadWorkspace.vue',
  'pages/sample-automation/components/SampleAutomationWorkspace.vue',
  'pages/shipping-automation/components/ShippingAutomationWorkspace.vue',
  'pages/shipping-automation-2/components/ShippingAutomation2Workspace.vue',
  'pages/shipping-automation-2/shippingAutomation2Model.ts',
  'pages/tc-inv-automation/components/TcInvAutomationWorkspace.vue',
  'pages/tms-finance-internal-reconciliation/tmsFinanceUploadFields.ts',
  'pages/web-automation/WebAutomationScenarioPage.vue',
  'pages/web-automation/webAutomationErrors.ts',
  'pages/xinlongtai-shipping-automation/components/XinlongtaiShippingAutomationWorkspace.vue',
  'pages/xo-tc-inv-automation/components/XoTcInvAutomationWorkspace.vue',
  'shared/ui/FileRequirementGuide.vue',
  'shared/i18n/appLanguage.ts',
] as const

function readProjectFile(relativePath: string): string {
  return readFileSync(new URL(`../../${relativePath}`, import.meta.url), 'utf8')
}

describe('Excel upload format policy', () => {
  it('does not leave workbook upload copy locked to xlsx or xlsx/xlsm only', () => {
    const source = sourceFiles
      .map((file) => `\n// ${file}\n${readProjectFile(file)}`)
      .join('\n')

    expect(source).not.toContain("accept: '.xlsx,.xlsm'")
    expect(source).not.toContain('accept=".xlsx,.xls"')
    expect(source).not.toContain('accept=".xlsx,.xls,.json"')
    expect(source).not.toContain('/\\.(xlsx|xls)$/i')
    expect(source).not.toContain('/\\.(xlsx|xls|json)$/i')
    expect(source).not.toContain('璇蜂笂浼?.xlsx 鎴?.xls 鏂囦欢銆?')
    expect(source).not.toContain('璇烽€夋嫨 .xlsx 鎴?.xls 鏂囦欢銆?')
    expect(source).not.toContain('鏀寔 .xlsx / .xls / .json')
    expect(source).not.toContain("acceptLabel: '支持 .xlsx / .xlsm'")
    expect(source).not.toContain("acceptLabel: '支持 .xlsx'")
    expect(source).not.toContain('仅支持 .xlsx')
    expect(source).not.toContain('支持 .xlsx / .xlsm')
  })
})
