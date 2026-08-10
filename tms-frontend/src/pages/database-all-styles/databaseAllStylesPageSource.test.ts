import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

const pageSource = readFileSync(
  fileURLToPath(new URL('./DatabaseAllStylesPage.vue', import.meta.url)),
  'utf8',
)

describe('DatabaseAllStylesPage source', () => {
  it('keeps the complete master-data workflow visible', () => {
    expect(pageSource).toContain('v-loading="loading"')
    expect(pageSource).toContain('v-if="errorMessage"')
    expect(pageSource).toContain('empty-text="暂无 All Styles 数据"')
    expect(pageSource).toContain('<ElDialog')
    expect(pageSource).toContain('accept=".xlsx"')
    expect(pageSource).toContain('<ElPagination')
  })

  it('provides sortable and configurable data columns', () => {
    expect(pageSource).toContain('<ElPopover')
    expect(pageSource).toContain('visibleColumns')
    expect(pageSource).toContain('sortable')
    expect(pageSource).toContain('FC Quantity (pcs)')
  })

  it('provides filterable multi-select filters and partial search', () => {
    expect(pageSource).toContain('multiple')
    expect(pageSource).toContain('filterable')
    expect(pageSource).toContain('filters.seasons')
    expect(pageSource).toContain('filters.packs')
    expect(pageSource).toContain('filters.factoryCodes')
    expect(pageSource).toContain('filters.months')
    expect(pageSource).toContain('filters.merchs')
    expect(pageSource).toContain('partialSearchMatcher')
  })

  it('exposes the complete transactional batch workflow', () => {
    expect(pageSource).toContain('OcBatchToolbar')
    expect(pageSource).toContain('OcFactorySelect')
    expect(pageSource).toContain('@paste')
    expect(pageSource).toContain('saveAllStylesBatch')
    expect(pageSource).toContain('batchFieldErrors')
    expect(pageSource).toContain('conflictRowKeys')
    expect(pageSource).toContain('revisionReloadRequired')
    expect(pageSource).toContain('batchFillField')
    expect(pageSource).toContain('adjustSelectedQuantity')
  })

  it('keeps compatibility paths, the factory management link, and correct status copy', () => {
    expect(pageSource).toContain('openCreateDialog')
    expect(pageSource).toContain('handleImportFile')
    expect(pageSource).toContain('downloadTemplate')
    expect(pageSource).toContain('exportData')
    expect(pageSource).toContain('/database/factories')
    expect(pageSource).toContain('资料待补充')
  })
})
