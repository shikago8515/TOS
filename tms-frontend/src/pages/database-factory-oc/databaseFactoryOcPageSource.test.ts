import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

const pageSource = readFileSync(
  fileURLToPath(new URL('./DatabaseFactoryOcPage.vue', import.meta.url)),
  'utf8',
)

describe('DatabaseFactoryOcPage source', () => {
  it('keeps the complete master-data workflow visible', () => {
    expect(pageSource).toContain('v-loading="loading"')
    expect(pageSource).toContain('v-if="errorMessage"')
    expect(pageSource).toContain('empty-text="暂无 Factory OC 数据"')
    expect(pageSource).toContain('<ElDialog')
    expect(pageSource).toContain('accept=".xlsx"')
    expect(pageSource).toContain('<ElPagination')
    expect(pageSource).toContain('sortable')
  })

  it('exposes month generation and the hardened batch-editing workflow', () => {
    expect(pageSource).toContain('OC (pcs)')
    expect(pageSource).toContain('OcBatchToolbar')
    expect(pageSource).toContain('批量生成月份')
    expect(pageSource).toContain('generationForm.factoryCodes')
    expect(pageSource).toContain('generationForm.startMonth')
    expect(pageSource).toContain('generationForm.endMonth')
    expect(pageSource).toContain('@paste="handleBatchPaste')
    expect(pageSource).toContain('saveFactoryCapacitiesBatch')
    expect(pageSource).toContain('revisionReloadRequired')
    expect(pageSource).toContain('toLocaleString')
  })

  it('uses filterable multi-selects and retains the factory management link', () => {
    expect(pageSource).toContain('to="/database/factories"')
    expect(pageSource).toContain('v-model="filters.factoryCodes"')
    expect(pageSource).toContain('v-model="filters.months"')
    expect(pageSource).toContain('multiple')
    expect(pageSource).toContain('filterable')
    expect(pageSource).toContain('filterFactoryOptions')
    expect(pageSource).toContain('filterMonthOptions')
  })
})
