import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

const currentResultPages = [
  '../../pages/draft-packing-compare/DraftPackingComparePage.vue',
  '../../pages/eric/EricPage.vue',
  '../../pages/excel-template-mapper-test/ExcelSmartProcessPanel.vue',
  '../../pages/excel-template-mapper-test/ExcelTemplateMapperTestPage.vue',
  '../../pages/iplex-dual-table-compare/IplexDualTableComparePage.vue',
  '../../pages/jane-finished-goods-merge/JaneFinishedGoodsMergePage.vue',
  '../../pages/jason-result-set-excel/JasonResultSetExcelPage.vue',
  '../../pages/jane/JanePage.vue',
  '../../pages/jane-bom-compare/JaneBomComparePage.vue',
  '../../pages/jane-bom-summary/JaneBomSummaryPage.vue',
  '../../pages/jane-outbound-compare/JaneOutboundComparePage.vue',
  '../../pages/jessca-packing-goods-description-check/JesscaPackingGoodsDescriptionCheckPage.vue',
  '../../pages/jessca-tc-inv-template/JesscaTcInvTemplatePage.vue',
  '../../pages/jessca/JesscaPage.vue',
  '../../pages/sophia-tina/SophiaTinaPage.vue',
  '../../pages/tms-finance-internal-reconciliation/TmsFinanceInternalReconciliationPage.vue',
]

const multiResultPages = new Set([
  '../../pages/jessca-tc-inv-template/JesscaTcInvTemplatePage.vue',
])

function readPageSource(path: string): string {
  return readFileSync(new URL(path, import.meta.url), 'utf8')
}

function readSharedHistoryComposableSource(): string {
  return readFileSync(
    new URL('../ui/excel-process/useExcelProcessHistory.ts', import.meta.url),
    'utf8',
  )
}

describe('current result download source', () => {
  it.each(currentResultPages)('%s uses the shared current-result download helper', (path) => {
    const source = readPageSource(path)

    if (multiResultPages.has(path)) {
      expect(source).toContain('downloadCurrentProcessResult')
      expect(source).toContain('readProcessHistoryMetadata')
      expect(source).toContain('resultDownloadPath')
      expect(source).toContain('resultFile')
      return
    }

    if (source.includes('useExcelProcessHistory')) {
      const sharedSource = readSharedHistoryComposableSource()

      expect(source).toContain('downloadCurrentResult')
      expect(sharedSource).toContain('downloadCurrentProcessResult')
      expect(sharedSource).toContain('currentResultDownload')
      expect(sharedSource).toContain('resultDownloadPath')
      return
    }

    expect(source).toContain('downloadCurrentProcessResult')
    expect(source).toContain('currentResultDownload')
    expect(source).toContain('resultDownloadPath')
  })

  it.each(currentResultPages)('%s parses string and structured result filenames through shared code', (path) => {
    const source = readPageSource(path)
    if (source.includes('useExcelProcessHistory') && !multiResultPages.has(path)) return

    expect(source).toContain('readProcessOutputFilename')
  })
})
