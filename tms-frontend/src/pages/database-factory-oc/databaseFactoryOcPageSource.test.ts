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
    expect(pageSource).toContain('<OcWorkbookStatusBar')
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

  it('exposes month generation and the hardened batch-editing workflow', () => {
    expect(pageSource).toContain('OC (pcs)')
    expect(pageSource).toContain('按月份生成')
    expect(pageSource).toContain('generationForm.factoryCodes')
    expect(pageSource).toContain('generationForm.startMonth')
    expect(pageSource).toContain('generationForm.endMonth')
    expect(pageSource).toContain('loadAllCapacityKeys')
    expect(pageSource).toContain('generateFactoryOcRows')
    expect(pageSource).toContain('buildFactoryCapacityBatchRequest')
    expect(pageSource).toContain("capacityMode: 'set'")
    expect(pageSource).toContain('value="increase"')
    expect(pageSource).toContain('value="decrease"')
    expect(pageSource).toContain("listOcFactories('', true)")
    expect(pageSource).toContain('loadRequestSequence')
    expect(pageSource).toContain('toLocaleString')
  })

  it('uses filterable multi-selects and retains the factory management link', () => {
    expect(pageSource).toContain('<OcFactoryDirectoryDrawer')
    expect(pageSource).toContain('openFactoryDrawer')
    expect(pageSource).toContain('v-model="filters.factoryCodes"')
    expect(pageSource).toContain('v-model="filters.months"')
    expect(pageSource).toContain('multiple')
    expect(pageSource).toContain('filterable')
    expect(pageSource).toContain('支持部分匹配且不区分大小写')
  })

  it('keeps editor deletion native and exposes safe factory clearing', () => {
    const factorySelectStart = pageSource.indexOf('v-model="row.factoryCode"')
    const factorySelectEnd = pageSource.indexOf('</ElSelect>', factorySelectStart)
    const factorySelectSource = pageSource.slice(factorySelectStart, factorySelectEnd)

    expect(pageSource).toContain('@keydown="handleGridKeydown"')
    expect(pageSource).not.toContain('@keydown.delete.prevent="deleteSelectedRows"')
    expect(factorySelectSource).toContain('clearable')
    expect(factorySelectSource).toContain(':value-on-clear="\'\'"')
  })
})
