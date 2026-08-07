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
})
