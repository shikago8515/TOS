import { describe, expect, it } from 'vitest'

import { generateFactoryMonthRows } from './factoryOcPageModel'

describe('generateFactoryMonthRows', () => {
  it('generates every unique factory and month pair in canonical order', () => {
    const result = generateFactoryMonthRows(
      ['3lp001', '1L8012', '1l8006', '1L8006'],
      '2026-09',
      '2026-12',
      new Set(),
    )

    expect(result.conflicts).toEqual([])
    expect(result.rows).toHaveLength(12)
    expect(result.rows[0]).toEqual({
      factory_code: '1L8006',
      capacity_month: '2026-09',
      capacity_value: null,
    })
    expect(result.rows.at(-1)).toEqual({
      factory_code: '3LP001',
      capacity_month: '2026-12',
      capacity_value: null,
    })
  })

  it('reports loaded keys as conflicts without generating replacement rows', () => {
    const result = generateFactoryMonthRows(
      ['1L8006'],
      '2026-09',
      '2026-10',
      new Set(['1L8006/2026-09']),
    )

    expect(result.conflicts).toEqual(['1L8006/2026-09'])
    expect(result.rows).toEqual([
      {
        factory_code: '1L8006',
        capacity_month: '2026-10',
        capacity_value: null,
      },
    ])
  })

  it('generates an inclusive month range across calendar years', () => {
    const result = generateFactoryMonthRows(
      ['1L8012'],
      '2026-11',
      '2027-02',
      new Set(),
    )

    expect(result.rows.map((row) => row.capacity_month)).toEqual([
      '2026-11',
      '2026-12',
      '2027-01',
      '2027-02',
    ])
    expect(result.conflicts).toEqual([])
  })

  it('returns no rows when no factory is selected', () => {
    expect(generateFactoryMonthRows([], '2026-12', '2027-01', new Set())).toEqual({
      rows: [],
      conflicts: [],
    })
  })

  it('rejects a reversed month range with the user-facing message', () => {
    expect(() => generateFactoryMonthRows(['1L8006'], '2026-12', '2026-09', new Set()))
      .toThrow(new RangeError('结束月份不能早于开始月份。'))
  })

  it('rejects malformed months with the exact user-facing message', () => {
    expect(() => generateFactoryMonthRows(['1L8006'], '2026-9', '2026-10', new Set()))
      .toThrow(new RangeError('月份格式必须为 YYYY-MM。'))
  })
})
