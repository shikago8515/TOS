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
    expect(pageSource).toContain('label="FC Qty (件)"')
  })
})
