import { describe, expect, it } from 'vitest'

import { defaultPacksForYear, formatQuantityInK, parseQuantity } from './ocFormatters'

describe('OC formatters', () => {
  it('formats exact decimal strings as quantities in K', () => {
    expect(formatQuantityInK('230000')).toBe('230')
    expect(formatQuantityInK('125500')).toBe('125.5')
    expect(formatQuantityInK('1')).toBe('0.001')
    expect(formatQuantityInK('-1234')).toBe('-1.234')
    expect(formatQuantityInK(null)).toBe('—')
  })

  it('parses decimal API values without returning NaN', () => {
    expect(parseQuantity('125000.25')).toBe(125000.25)
    expect(parseQuantity(undefined)).toBeNull()
    expect(parseQuantity('not-a-number')).toBeNull()
  })

  it('builds the year pack sequence from the confirmed rule', () => {
    expect(defaultPacksForYear(2026)).toEqual(['SS26', 'FW26', 'SS27'])
    expect(defaultPacksForYear(2099)).toEqual(['SS99', 'FW99', 'SS00'])
  })
})
