import { describe, expect, it } from 'vitest'

import {
  createEmptyAllStyleRow,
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
})
