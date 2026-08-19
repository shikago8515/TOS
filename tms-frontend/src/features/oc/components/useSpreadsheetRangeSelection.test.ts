// @vitest-environment jsdom

import { describe, expect, it } from 'vitest'

import {
  parseTabularClipboard,
  serializeTabularCells,
  shouldHandleSpreadsheetClearKey,
} from './useSpreadsheetRangeSelection'

function dispatchDecision(target: HTMLElement, key: string): boolean {
  let decision = false
  target.addEventListener('keydown', (event) => {
    decision = shouldHandleSpreadsheetClearKey(event)
  }, { once: true })
  target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))
  return decision
}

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

describe('spreadsheet clear key guard', () => {
  it('handles Delete only when the grid rather than an editor owns the event', () => {
    const grid = document.createElement('div')
    const input = document.createElement('input')
    const textarea = document.createElement('textarea')
    const combobox = document.createElement('div')
    combobox.setAttribute('role', 'combobox')
    const editable = document.createElement('div')
    editable.contentEditable = 'true'

    expect(dispatchDecision(grid, 'Delete')).toBe(true)
    expect(dispatchDecision(grid, 'Backspace')).toBe(false)
    expect(dispatchDecision(input, 'Delete')).toBe(false)
    expect(dispatchDecision(textarea, 'Backspace')).toBe(false)
    expect(dispatchDecision(combobox, 'Delete')).toBe(false)
    expect(dispatchDecision(editable, 'Delete')).toBe(false)
  })
})
