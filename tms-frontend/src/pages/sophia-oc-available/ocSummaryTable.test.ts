import { describe, expect, it } from 'vitest'

import type { OcDetailRow, OcSummaryRow } from '../../features/oc/ocTypes'
import {
  buildOcSummaryDisplayRows,
  filterOcSummaryDisplayRows,
  getSummaryFactorySpan,
} from './ocSummaryTable'

function detail(factoryCode: string, factoryName: string, month: string, capacity: number): OcDetailRow {
  return {
    factory_code: factoryCode,
    factory_name: factoryName,
    month,
    capacity_value: capacity,
    existing_order_quantity: 20_000,
    planned_total_order: 30_000,
    oc_available: capacity - 50_000,
    packs: {},
  }
}

const details = [
  detail('F002', 'Factory Two', '2026-10', 220_000),
  detail('F001', 'Factory One', '2026-10', 210_000),
  detail('F001', 'Factory One', '2026-09', 200_000),
  detail('F002', 'Factory Two', '2026-09', 215_000),
]

const totals: OcSummaryRow[] = [
  {
    month: '2026-09',
    factories: [
      { factory_code: 'F001', factory_name: 'Factory One' },
      { factory_code: 'F002', factory_name: 'Factory Two' },
    ],
    factory_count: 2,
    capacity_value: 415_000,
    existing_order_quantity: 40_000,
    planned_total_order: 60_000,
    oc_available: 315_000,
  },
  {
    month: '2026-10',
    factories: [
      { factory_code: 'F001', factory_name: 'Factory One' },
      { factory_code: 'F002', factory_name: 'Factory Two' },
    ],
    factory_count: 2,
    capacity_value: 430_000,
    existing_order_quantity: 40_000,
    planned_total_order: 60_000,
    oc_available: 330_000,
  },
]

describe('OC summary display rows', () => {
  it('requires an explicit factory selection and does not expose all-factory totals', () => {
    expect(buildOcSummaryDisplayRows(details, totals, [])).toEqual([])
  })

  it('sorts one factory by month without a duplicate total group', () => {
    const rows = buildOcSummaryDisplayRows(details, totals, ['F001'])
    expect(rows.map((row) => [row.groupKey, row.month])).toEqual([
      ['factory:F001', '2026-09'],
      ['factory:F001', '2026-10'],
    ])
    expect(rows[0]?.factoryLabel).toBe('F001 - Factory One')
  })

  it('appends monthly totals after multiple selected factory groups', () => {
    const rows = buildOcSummaryDisplayRows(details, totals, ['F002', 'F001'])
    expect(rows.map((row) => [row.groupKey, row.month])).toEqual([
      ['factory:F001', '2026-09'],
      ['factory:F001', '2026-10'],
      ['factory:F002', '2026-09'],
      ['factory:F002', '2026-10'],
      ['selected-total', '2026-09'],
      ['selected-total', '2026-10'],
    ])
    expect(rows.at(-1)?.factoryLabel).toBe('所选工厂合计')
  })

  it('filters before calculating merged Factory spans', () => {
    const rows = buildOcSummaryDisplayRows(details, totals, ['F001', 'F002'])
    const filtered = filterOcSummaryDisplayRows(rows, '2026-10')
    expect(filtered).toHaveLength(3)
    expect(getSummaryFactorySpan(filtered, 0, 0)).toEqual([1, 1])
    expect(getSummaryFactorySpan(filtered, 1, 0)).toEqual([1, 1])
    expect(getSummaryFactorySpan(filtered, 2, 0)).toEqual([1, 1])
    expect(getSummaryFactorySpan(rows, 0, 0)).toEqual([2, 1])
    expect(getSummaryFactorySpan(rows, 1, 0)).toEqual([0, 0])
    expect(getSummaryFactorySpan(rows, 0, 1)).toEqual([1, 1])
  })
})
