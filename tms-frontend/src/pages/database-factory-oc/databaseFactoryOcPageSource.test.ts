import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

const pageSource = readFileSync(
  fileURLToPath(new URL('./DatabaseFactoryOcPage.vue', import.meta.url)),
  'utf8',
)

describe('DatabaseFactoryOcPage source', () => {
  it('provides the shared Excel workbook workflow', () => {
    expect(pageSource).toContain('v-loading="loading"')
    expect(pageSource).toContain('<OcWorkbookShell')
    expect(pageSource).toContain('<OcWorkbookTabs')
    expect(pageSource).toContain('class="spreadsheet-table factory-oc-table"')
    expect(pageSource).toContain('saveFactoryCapacitiesBatch')
    expect(pageSource).toContain('copySelectedRows')
    expect(pageSource).toContain('pasteFromClipboard')
    expect(pageSource).toContain("applyClipboardText(text, 'insert')")
    expect(pageSource).toContain("applyClipboardText(text, 'overwrite')")
    expect(pageSource).toContain('internalClipboardText')
    expect(pageSource).toContain('useSpreadsheetRangeSelection')
    expect(pageSource).toContain('startCellSelection')
    expect(pageSource).toContain('applyCellClipboardText')
    expect(pageSource).toContain('ensureSpreadsheetDraftRows')
    expect(pageSource).toContain('{{ rowIndex + 1 }}')
    expect(pageSource).not.toContain('class="filler-row"')
    expect(pageSource).toContain('批量修改 Factory OC')
    expect(pageSource).toContain('accept=".xlsx"')
    expect(pageSource).toContain('<ElPagination')
    expect(pageSource).toContain('<OcWorkbookAppearancePopover')
    expect(pageSource).toContain('formatPcsInput')
    expect(pageSource).toContain('parsePcsInput')
    expect(pageSource).toContain('togglePageFullscreen')
  })
})
