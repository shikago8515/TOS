import { describe, expect, it } from 'vitest'

import {
  parseFactoryOcClipboard,
  serializeFactoryOcRows,
  validateFactoryOcRow,
} from './factoryOcWorkspace'

const factories = [
  { factory_code: '1L8006', factory_name: 'DDSLT' },
  { factory_code: '1L8012', factory_name: 'VENT' },
]

describe('factoryOcWorkspace', () => {
  it('parses Excel rows and fills the factory name from the directory', () => {
    const rows = parseFactoryOcClipboard('Factory Code\tFactory\tMonth\tOC (pcs)\n1l8012\t\t2026/9\t100,000', factories)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ factoryCode: '1L8012', factoryName: 'VENT', month: '2026-09', capacity: 100000 })
  })

  it('validates required Factory OC fields', () => {
    const [row] = parseFactoryOcClipboard('1L8006\tDDSLT\t2026-09\t233000', factories)
    expect(validateFactoryOcRow(row)).toEqual([])
    row.month = ''
    expect(validateFactoryOcRow(row)).toContain('Month')
  })

  it('serializes rows as tab-separated Excel content', () => {
    const [row] = parseFactoryOcClipboard('1L8006\tDDSLT\t2026-09\t233000', factories)
    expect(serializeFactoryOcRows([row])).toContain('1L8006\tDDSLT\t2026-09\t233000')
  })
})
