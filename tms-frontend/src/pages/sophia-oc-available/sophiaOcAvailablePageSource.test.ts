import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

const pageSource = readFileSync(
  fileURLToPath(new URL('./SophiaOcAvailablePage.vue', import.meta.url)),
  'utf8',
)

describe('SophiaOcAvailablePage source', () => {
  it('provides filters, release import, both views, warnings, and exports', () => {
    expect(pageSource).toContain('v-model="year"')
    expect(pageSource).toContain('v-model="selectedFactories"')
    expect(pageSource).toContain('v-model="selectedPacks"')
    expect(pageSource).toContain('accept=".xlsx"')
    expect(pageSource).toContain("activeView === 'detail'")
    expect(pageSource).toContain('matrix.summary')
    expect(pageSource).toContain('matrix.warnings')
    expect(pageSource).toContain("exportView('detail')")
    expect(pageSource).toContain("exportView('summary')")
  })

  it('keeps calculated availability read-only while allowing Y/N overrides', () => {
    expect(pageSource).toContain('formatQuantityInK(scope.row.oc_available)')
    expect(pageSource).toContain('changeStatus(scope.row, pack, value)')
    expect(pageSource).toContain('<ElOption label="Y" value="Y" />')
    expect(pageSource).toContain('<ElOption label="N" value="N" />')
  })

  it('uses structured filter Pack names without sending object values', () => {
    expect(pageSource).toContain(':key="pack.pack"')
    expect(pageSource).toContain(':label="pack.pack"')
    expect(pageSource).toContain(':value="pack.pack"')
    expect(pageSource).toContain('option.pack === pack')
  })

  it('provides every required shared query field', () => {
    const querySource = pageSource.match(/function query\(\): OcQuery \{[\s\S]*?\n\}/)?.[0] ?? ''

    expect(querySource).toContain('seasons: []')
    expect(querySource).toContain('months: []')
    expect(querySource).toContain("sortBy: 'factory_code'")
    expect(querySource).toContain("sortOrder: 'asc'")
  })
})
