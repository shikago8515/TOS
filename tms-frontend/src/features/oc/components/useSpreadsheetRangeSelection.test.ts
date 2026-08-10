import { describe, expect, it } from 'vitest'

import { parseTabularClipboard, serializeTabularCells } from './useSpreadsheetRangeSelection'

describe('spreadsheet range clipboard helpers', () => {
  it('parses a two-dimensional clipboard matrix', () => {
    expect(parseTabularClipboard('A\tB\nC\tD')).toEqual([['A', 'B'], ['C', 'D']])
  })

  it('serializes only the requested cell range without row headers', () => {
    const rows = [{ a: 'A1', b: 'B1' }, { a: 'A2', b: 'B2' }]
    expect(serializeTabularCells(rows, ['a', 'b'] as const, (row, column) => row[column]))
      .toBe('A1\tB1\nA2\tB2')
  })
})
