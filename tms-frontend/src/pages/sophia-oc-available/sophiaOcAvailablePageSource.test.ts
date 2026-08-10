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
    expect(pageSource).toContain('v-model="selectedFactoryCodes"')
    expect(pageSource).toContain('v-model="selectedSeasons"')
    expect(pageSource).toContain('v-model="selectedMonths"')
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
    expect(pageSource).toContain('applyCellStatus(scope.row, pack,')
    expect(pageSource).toContain('批量设为 Y')
    expect(pageSource).toContain('恢复默认')
  })

  it('uses structured filter Pack names and renders only linked display Packs', () => {
    expect(pageSource).toContain('v-for="pack in packOptions"')
    expect(pageSource).toContain(':key="pack.pack"')
    expect(pageSource).toContain(':label="pack.pack"')
    expect(pageSource).toContain(':value="pack.pack"')
    expect(pageSource).toContain('v-for="pack in displayPacks"')
  })

  it('uses complete PPT headers, one shared unit note, selection, and custom sorting', () => {
    expect(pageSource).toContain('Existing Order Qtty')
    expect(pageSource).toContain('Planned Total Order')
    expect(pageSource).toContain('OC available')
    expect(pageSource).toContain('Unit: K')
    expect(pageSource).toContain('sortable="custom"')
    expect(pageSource).toContain('@selection-change')
    expect(pageSource).not.toContain('(K pcs)')
  })

  it('renders actual summary factory text and delegates state to the composable', () => {
    expect(pageSource).toContain('formatSummaryFactories(scope.row)')
    expect(pageSource).not.toContain('prop="factory_count"')
    expect(pageSource).toContain('useSophiaOcAvailable')
  })
})
