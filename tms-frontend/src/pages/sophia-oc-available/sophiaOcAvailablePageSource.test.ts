import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

const pageSource = readFileSync(
  fileURLToPath(new URL('./SophiaOcAvailablePage.vue', import.meta.url)),
  'utf8',
)

describe('SophiaOcAvailablePage source', () => {
  it('provides filters, release import, both views, warnings, and exports', () => {
    expect(pageSource).toContain('<OcWorkbookShell')
    expect(pageSource).toContain('<OcWorkbookStatusBar')
    expect(pageSource).toContain('v-model="year"')
    expect(pageSource).toContain('v-model="selectedFactoryCodes"')
    expect(pageSource).toContain('v-model="selectedSeasons"')
    expect(pageSource).toContain('v-model="selectedMonths"')
    expect(pageSource).toContain('v-model="selectedPacks"')
    expect(pageSource).toContain('v-model="selectedMonths"')
    expect(pageSource).toContain('accept=".xlsx"')
    expect(pageSource).toContain("activeView === 'detail'")
    expect(pageSource).toContain('filteredSummaryRows')
    expect(pageSource).toContain('matrix.warnings')
    expect(pageSource).toContain("exportView('detail')")
    expect(pageSource).toContain("exportView('summary')")
    expect(pageSource).toContain('<ElPagination')
    expect(pageSource).toContain(':data="pagedDetails"')
    expect(pageSource).toContain(':data="filteredSummaryRows"')
    expect(pageSource).toContain(':index="tableRowIndex"')
    expect(pageSource).toContain('return (page.value - 1) * pageSize.value + index + 1')
    expect(pageSource).toContain('<OcWorkbookAppearancePopover')
    expect(pageSource).toContain('copyCurrentView')
  })

  it('keeps calculated availability read-only while allowing Y/N overrides', () => {
    expect(pageSource).toContain('formatQuantityInK(scope.row.oc_available)')
    expect(pageSource).toContain('applyCellStatus(scope.row, pack, normalizeStatus(value))')
    expect(pageSource).toContain('<ElOption label="Y" value="Y" />')
    expect(pageSource).toContain('<ElOption label="N" value="N" />')
    expect(pageSource).toContain("applyStatus(pack, status, 'filtered')")
    expect(pageSource).toContain('applySelectedStatus(null)')
    expect(pageSource).toContain('useSophiaOcAvailable')
  })

  it('renders a non-paginated Factory-first summary with merged groups', () => {
    const summaryStart = pageSource.indexOf('v-else-if="hasSummaryFactorySelection"')
    const summaryEnd = pageSource.indexOf('</ElTable>', summaryStart)
    const summarySource = pageSource.slice(summaryStart, summaryEnd)

    expect(summarySource).toContain(':data="filteredSummaryRows"')
    expect(summarySource).toContain(':span-method="summarySpanMethod"')
    expect(summarySource.indexOf('label="Factory"')).toBeLessThan(summarySource.indexOf('label="Month"'))
    expect(summarySource).not.toContain('type="index"')
    expect(pageSource).toContain('请先选择需要汇总的工厂')
    expect(pageSource).toContain('v-if="activeView === \'detail\'"')
    expect(pageSource).not.toContain(':data="pagedSummary"')
  })
})
