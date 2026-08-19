import { describe, expect, it } from 'vitest'

import {
  applyAllStyleQuantityBatch,
  buildAllStylesBatchRequest,
  clearAllStyleSpreadsheetCell,
  createEmptyAllStyleRow,
  isBlankAllStyleRow,
  parseClipboardRows,
  serializeRowsForClipboard,
  toBatchItem,
  toEditableAllStyleSummaryRow,
  validateEditableRow,
} from './allStylesWorkspace'

const factories = [
  { factory_code: '1L8006', factory_name: 'DDSLT' },
  { factory_code: '1L8012', factory_name: 'VENT' },
  { factory_code: '3LP001', factory_name: 'XO' },
]

describe('All Styles Excel workspace', () => {
  it('parses Excel clipboard rows and auto-fills the factory name', () => {
    const rows = parseClipboardRows(
      [
        'Pack\tSeason\tWorking Number\tFactory Code\tFactory\tMerch\tFC Month\tFC Qty (pcs)',
        'SS27 RC ANIMAL PACK-WOMEN\tSS27\tRC27010W007\t1l8012\t\tMaggie\t\t',
      ].join('\n'),
      factories,
    )

    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      factoryCode: '1L8012',
      factoryName: 'VENT',
      fcMonth: '',
      fcQuantity: null,
    })
  })

  it('keeps FC Month and FC Qty optional in the batch payload', () => {
    const row = createEmptyAllStyleRow()
    Object.assign(row, {
      pack: 'SS27 RC ANIMAL PACK-WOMEN',
      season: 'SS27',
      workingNumber: 'RC27010W007',
      factoryCode: '1L8012',
      factoryName: 'VENT',
      merch: 'Maggie',
    })

    expect(validateEditableRow(row)).toEqual([])
    expect(toBatchItem(row)).toMatchObject({ fc_month: null, fc_quantity: null })
  })

  it('requires FC Month and FC Qty to be filled or cleared together', () => {
    const row = createEmptyAllStyleRow()
    Object.assign(row, {
      pack: 'PACK-A',
      season: 'SS27',
      workingNumber: 'WN-001',
      factoryCode: '1L8012',
      factoryName: 'VENT',
      merch: 'Maggie',
      fcMonth: '2027-01',
    })

    expect(validateEditableRow(row, factories)).toContain('FC Qty (pcs)')
    row.fcMonth = ''
    row.fcQuantity = 1000
    expect(validateEditableRow(row, factories)).toContain('FC Month')
  })

  it('allows an unchanged inactive historical factory but blocks new use', () => {
    const inactiveFactories = [
      ...factories,
      { factory_code: 'OLD001', factory_name: 'OLD', is_active: false },
    ]
    const historical = createEmptyAllStyleRow()
    Object.assign(historical, {
      id: 9,
      updatedAt: '2026-08-11T08:00:00Z',
      originalFactoryCode: 'OLD001',
      pack: 'PACK-A',
      season: 'SS27',
      workingNumber: 'WN-001',
      factoryCode: 'OLD001',
      factoryName: 'OLD',
      merch: 'Maggie',
    })
    const created = { ...historical, key: 'new-row', id: undefined, updatedAt: undefined }

    expect(validateEditableRow(historical, inactiveFactories)).toEqual([])
    expect(validateEditableRow(created, inactiveFactories)).toContain('Factory Code')
  })

  it('builds optimistic create, update, and delete requests', () => {
    const created = createEmptyAllStyleRow()
    Object.assign(created, {
      pack: 'PACK-A', season: 'SS27', workingNumber: 'WN-001', factoryCode: '1L8012',
      factoryName: 'VENT', merch: 'Maggie',
    })
    const updated = { ...created, key: 'record-7', id: 7, updatedAt: 'v7' }

    expect(buildAllStylesBatchRequest([created, updated], [{ id: 8, expectedUpdatedAt: 'v8' }])).toEqual({
      creates: [{ values: expect.objectContaining({ pack: 'PACK-A' }) }],
      updates: [{ id: 7, expected_updated_at: 'v7', values: expect.objectContaining({ working_number: 'WN-001' }) }],
      deletes: [{ id: 8, expected_updated_at: 'v8' }],
    })
  })

  it('sets, increases, and decreases selected quantities without going below zero', () => {
    const first = { ...createEmptyAllStyleRow(), key: 'first', fcQuantity: 100 }
    const second = { ...createEmptyAllStyleRow(), key: 'second', fcQuantity: 50 }
    const selected = new Set(['first'])

    expect(applyAllStyleQuantityBatch([first, second], selected, 'set', 20)[0].fcQuantity).toBe(20)
    expect(applyAllStyleQuantityBatch([first, second], selected, 'increase', 20)[0].fcQuantity).toBe(120)
    expect(applyAllStyleQuantityBatch([first, second], selected, 'decrease', 150)[0].fcQuantity).toBe(0)
    expect(applyAllStyleQuantityBatch([first, second], selected, 'increase', 20)[1].fcQuantity).toBe(50)
  })

  it('serializes selected rows with the expected Excel headers', () => {
    const row = createEmptyAllStyleRow()
    row.pack = 'SS27 RC LIBERTY PACK'
    const text = serializeRowsForClipboard([row])

    expect(text).toContain('Working Number')
    expect(text).toContain('FC Qty (pcs)')
    expect(text).toContain('SS27 RC LIBERTY PACK')
  })

  it('maps an aggregated response to a readonly workbook row', () => {
    const row = toEditableAllStyleSummaryRow({
      pack: 'SS27 RC LIBERTY PACK',
      season: 'SS27',
      working_number: 'RC27030W000',
      factory_code: '1L8006',
      factory_name: 'DDSLT',
      merch: 'Kelly/Kate',
      fc_month: null,
      fc_quantity: '180000',
      source_count: 2,
    }, 0)

    expect(row).toMatchObject({
      factoryCode: '1L8006',
      factoryName: 'DDSLT',
      fcMonth: '',
      fcQuantity: 180000,
      readonly: true,
      sourceCount: 2,
    })
  })

  it('clears editable cells and keeps the linked factory fields consistent', () => {
    const row = createEmptyAllStyleRow()
    Object.assign(row, {
      factoryCode: '1L8006',
      factoryName: 'DDSLT',
      merch: 'Maggie',
      fcQuantity: 100,
      dirty: false,
    })

    expect(clearAllStyleSpreadsheetCell(row, 'factoryCode')).toBe(true)
    expect(row).toMatchObject({ factoryCode: '', factoryName: '', dirty: true })
    expect(clearAllStyleSpreadsheetCell(row, 'factoryName')).toBe(false)
    expect(clearAllStyleSpreadsheetCell(row, 'fcQuantity')).toBe(true)
    expect(row.fcQuantity).toBeNull()
    expect(clearAllStyleSpreadsheetCell(row, 'merch')).toBe(true)
    expect(isBlankAllStyleRow(row)).toBe(true)
  })

  it('does not clear readonly summary rows', () => {
    const row = toEditableAllStyleSummaryRow({
      pack: 'PACK-A',
      season: 'SS27',
      working_number: 'WN-001',
      factory_code: '1L8006',
      factory_name: 'DDSLT',
      merch: 'Maggie',
      fc_month: null,
      fc_quantity: '100',
      source_count: 1,
    }, 0)

    expect(clearAllStyleSpreadsheetCell(row, 'pack')).toBe(false)
    expect(row.pack).toBe('PACK-A')
  })

  it('keeps Factory Code required after clearing it from a nonblank row', () => {
    const row = createEmptyAllStyleRow()
    Object.assign(row, {
      pack: 'PACK-A',
      season: 'SS27',
      workingNumber: 'WN-001',
      factoryCode: '1L8006',
      factoryName: 'DDSLT',
      merch: 'Maggie',
    })

    clearAllStyleSpreadsheetCell(row, 'factoryCode')

    expect(validateEditableRow(row, factories)).toContain('Factory Code')
  })
})
