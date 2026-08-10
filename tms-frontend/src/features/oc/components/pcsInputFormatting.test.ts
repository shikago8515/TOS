import { describe, expect, it } from 'vitest'

import { formatPcsInput, parsePcsInput } from './pcsInputFormatting'

describe('pcs input formatting', () => {
  it('formats values with thousands separators', () => {
    expect(formatPcsInput('230000')).toBe('230,000')
    expect(formatPcsInput('1234.5')).toBe('1,234.5')
  })

  it('parses formatted values back to numeric text', () => {
    expect(parsePcsInput('230,000.25')).toBe('230000.25')
  })
})
