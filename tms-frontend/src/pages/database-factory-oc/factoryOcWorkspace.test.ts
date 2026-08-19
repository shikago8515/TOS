import { describe, expect, it } from 'vitest'

import {
  applyFactoryCapacityBatch,
  buildFactoryCapacityBatchRequest,
  clearFactoryOcSpreadsheetCell,
  createEmptyFactoryOcRow,
  generateFactoryOcRows,
  isBlankFactoryOcRow,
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

  it('builds optimistic create, update, and delete requests', () => {
    const [created] = parseFactoryOcClipboard('1L8006\tDDSLT\t2026-09\t233000', factories)
    const updated = { ...created, key: 'record-4', id: 4, updatedAt: 'v4' }

    expect(buildFactoryCapacityBatchRequest([created, updated], [{ id: 5, expectedUpdatedAt: 'v5' }])).toEqual({
      creates: [{ values: expect.objectContaining({ factory_code: '1L8006' }) }],
      updates: [{ id: 4, expected_updated_at: 'v4', values: expect.objectContaining({ capacity_month: '2026-09' }) }],
      deletes: [{ id: 5, expected_updated_at: 'v5' }],
    })
  })

  it('generates only missing factory-month rows across an inclusive range', () => {
    const result = generateFactoryOcRows(
      factories,
      ['1L8006', '1L8012'],
      '2026-09',
      '2026-10',
      new Set(['1L8006/2026-09']),
    )

    expect(result.skippedCount).toBe(1)
    expect(result.rows.map((row) => `${row.factoryCode}/${row.month}`)).toEqual([
      '1L8006/2026-10',
      '1L8012/2026-09',
      '1L8012/2026-10',
    ])
    expect(result.rows.every((row) => row.capacity === null && row.dirty)).toBe(true)
  })

  it('blocks unknown factories but permits an unchanged inactive historical factory', () => {
    const directory = [...factories, { factory_code: 'OLD001', factory_name: 'OLD', is_active: false }]
    const [row] = parseFactoryOcClipboard('OLD001\tOLD\t2026-09\t100', directory)
    Object.assign(row, { id: 3, updatedAt: 'v3', originalFactoryCode: 'OLD001' })

    expect(validateFactoryOcRow(row, directory)).toEqual([])
    expect(validateFactoryOcRow({ ...row, key: 'new', id: undefined, updatedAt: undefined }, directory)).toContain('Factory Code')
  })

  it('sets, increases, and decreases selected OC values without going below zero', () => {
    const [first] = parseFactoryOcClipboard('1L8006\tDDSLT\t2026-09\t100', factories)
    const [second] = parseFactoryOcClipboard('1L8012\tVENT\t2026-09\t50', factories)
    const selected = new Set([first.key])

    expect(applyFactoryCapacityBatch([first, second], selected, 'set', 20)[0].capacity).toBe(20)
    expect(applyFactoryCapacityBatch([first, second], selected, 'increase', 20)[0].capacity).toBe(120)
    expect(applyFactoryCapacityBatch([first, second], selected, 'decrease', 150)[0].capacity).toBe(0)
    expect(applyFactoryCapacityBatch([first, second], selected, 'increase', 20)[1].capacity).toBe(50)
  })

  it('clears factory cells safely and recognizes the restored blank draft', () => {
    const row = createEmptyFactoryOcRow()
    Object.assign(row, {
      factoryCode: '1L8006',
      factoryName: 'DDSLT',
      capacity: 100,
      dirty: false,
    })

    expect(clearFactoryOcSpreadsheetCell(row, 'factoryCode')).toBe(true)
    expect(row).toMatchObject({ factoryCode: '', factoryName: '', dirty: true })
    expect(clearFactoryOcSpreadsheetCell(row, 'factoryName')).toBe(false)
    expect(clearFactoryOcSpreadsheetCell(row, 'capacity')).toBe(true)
    expect(row.capacity).toBeNull()
    expect(isBlankFactoryOcRow(row)).toBe(true)
  })

  it('keeps Factory Code required after clearing it from a nonblank Factory OC row', () => {
    const row = createEmptyFactoryOcRow()
    Object.assign(row, {
      factoryCode: '1L8006',
      factoryName: 'DDSLT',
      month: '2026-09',
      capacity: 100,
    })

    clearFactoryOcSpreadsheetCell(row, 'factoryCode')

    expect(validateFactoryOcRow(row, factories)).toContain('Factory Code')
  })
})
