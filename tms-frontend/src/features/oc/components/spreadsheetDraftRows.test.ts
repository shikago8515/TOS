import { describe, expect, it } from 'vitest'

import { ensureSpreadsheetDraftRows } from './spreadsheetDraftRows'

interface Row {
  value: string
}

describe('ensureSpreadsheetDraftRows', () => {
  it('turns the visible worksheet area into directly editable draft rows', () => {
    const rows: Row[] = [{ value: 'saved' }]
    ensureSpreadsheetDraftRows(rows, 5, () => ({ value: '' }), (row) => !row.value)
    expect(rows).toHaveLength(5)
    expect(rows.slice(1).every((row) => row.value === '')).toBe(true)
  })

  it('always leaves a blank row after a full page of data', () => {
    const rows: Row[] = [{ value: '1' }, { value: '2' }]
    ensureSpreadsheetDraftRows(rows, 2, () => ({ value: '' }), (row) => !row.value)
    expect(rows).toHaveLength(3)
    expect(rows[2].value).toBe('')
  })
})
