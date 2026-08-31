import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

const pageSource = readFileSync(
  fileURLToPath(new URL('./DatabaseAllStylesPage.vue', import.meta.url)),
  'utf8',
)
const styleSource = readFileSync(
  fileURLToPath(new URL('../../features/oc/oc-page.scss', import.meta.url)),
  'utf8',
)
const workbookStyleSource = readFileSync(
  fileURLToPath(new URL('./database-all-styles.scss', import.meta.url)),
  'utf8',
)

describe('DatabaseAllStylesPage source', () => {
  it('keeps the complete master-data workflow visible', () => {
    expect(pageSource).toContain('v-loading="loading"')
    expect(pageSource).toContain('<OcWorkbookShell')
    expect(pageSource).toContain('<OcWorkbookStatusBar')
    expect(pageSource).toContain('class="spreadsheet-table"')
    expect(pageSource).toContain('<ElDrawer')
    expect(pageSource).toContain('accept=".xlsx"')
    expect(pageSource).toContain('<ElPagination')
  })

  it('provides Excel-style editing and configurable data columns', () => {
    expect(pageSource).toContain('<ElPopover')
    expect(pageSource).toContain('visibleColumns')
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
    expect(pageSource).toContain('saveAllStylesBatch')
    expect(pageSource).toContain('FC Qty (pcs)')
    expect(pageSource).toContain('<OcFactoryDirectoryDrawer')
    expect(pageSource).toContain('<OcWorkbookActionToolbar')
    expect(pageSource).toContain(':appearance="appearance"')
    expect(pageSource).toContain('Forecast View')
    expect(pageSource).toContain('Style Identity')
    expect(pageSource).toContain('formatPcsInput')
    expect(pageSource).toContain('parsePcsInput')
    expect(pageSource).toContain('togglePageFullscreen')
  })

  it('uses optimistic transactions and the hardened batch-editing rules', () => {
    expect(pageSource).toContain('buildAllStylesBatchRequest')
    expect(pageSource).toContain("quantityMode: 'set'")
    expect(pageSource).toContain('value="increase"')
    expect(pageSource).toContain('value="decrease"')
    expect(pageSource).toContain("listOcFactories('', true)")
    expect(pageSource).toContain('validateEditableRow(row, filterOptions.factories)')
    expect(pageSource).toContain('loadRequestSequence')
    expect(pageSource).toContain('所有本地更改均已保留')
  })

  it('keeps editing keys, factory clearing, and the view selector usable', () => {
    const factorySelectStart = pageSource.indexOf('v-model="row.factoryCode"')
    const factorySelectEnd = pageSource.indexOf('</ElSelect>', factorySelectStart)
    const factorySelectSource = pageSource.slice(factorySelectStart, factorySelectEnd)

    expect(pageSource).toContain('page-class="database-all-styles-workbook"')
    expect(pageSource).toContain('@keydown="handleGridKeydown"')
    expect(pageSource).not.toContain('@keydown.delete.prevent="deleteSelectedRows"')
    expect(factorySelectSource).toContain('clearable')
    expect(factorySelectSource).toContain(':value-on-clear="\'\'"')
    expect(workbookStyleSource).toContain('flex: 0 0 148px')
    expect(workbookStyleSource).toContain('min-width: 148px')
    expect(workbookStyleSource).toContain('@media (max-width: 1600px)')
    expect(workbookStyleSource).toContain('.database-all-styles-workbook .workbook-toolbar')
  })
})
