import { describe, expect, it } from 'vitest'

import {
  DELAY_REPORT_FIELDS,
  applyReasonSelection,
  buildDelayReportBatchRequest,
  createEmptyDelayReportRow,
  emptyDelayReportValues,
  toEditableDelayReportRow,
  validateDelayReportRow,
  validateImportSettings,
} from './delayReportModel'

describe('Delay Report model', () => {
  it('defines the 24 canonical workbook fields in order', () => {
    expect(DELAY_REPORT_FIELDS).toHaveLength(24)
    expect(DELAY_REPORT_FIELDS[0]).toMatchObject({ key: 'factory_code', label: 'Factory Code' })
    expect(DELAY_REPORT_FIELDS[1]).toMatchObject({ key: 'po_number', label: 'PO Number', required: true })
    expect(DELAY_REPORT_FIELDS[14]).toMatchObject({ key: 'new_podd', label: 'New PODD', dataType: 'date' })
    expect(DELAY_REPORT_FIELDS[23]).toMatchObject({ key: 'fill_in_date', label: 'Fill-in Date' })
  })

  it('creates and validates an editable row without losing identifier zeros', () => {
    const row = createEmptyDelayReportRow()
    row.values.po_number = '000123'
    row.values.supplier_confirmed = 'Yes'

    expect(validateDelayReportRow(row)).toEqual([])
    expect(row.values.po_number).toBe('000123')
  })

  it('links a selected detail reason to its DRC code', () => {
    const row = createEmptyDelayReportRow()
    const updated = applyReasonSelection(
      row,
      'podd_detail_reason',
      '02    0006    FACTORY GENERAL CAPACITY PROBLEM',
      [{ label: '02    0006    FACTORY GENERAL CAPACITY PROBLEM', code: 6 }],
    )

    expect(updated.values.podd_detail_reason).toContain('FACTORY GENERAL CAPACITY')
    expect(updated.values.drc_new_podd).toBe(6)
    expect(updated.dirty).toBe(true)
  })

  it('builds create update and delete operations with row versions', () => {
    const created = createEmptyDelayReportRow()
    created.values.po_number = '000123'
    const updated = toEditableDelayReportRow({
      ...emptyDelayReportValues(),
      id: 7,
      po_number: '000124',
      supplier_confirmed: 'Null',
      row_version: 3,
      created_at: '2026-08-18T09:00:00',
      updated_at: '2026-08-18T09:00:00',
    })
    updated.values.new_podd = '2026-09-01'
    updated.dirty = true

    expect(buildDelayReportBatchRequest([created, updated], [{ id: 8, expectedRowVersion: 2 }])).toEqual({
      creates: [{ values: expect.objectContaining({ po_number: '000123' }) }],
      updates: [{
        id: 7,
        expected_row_version: 3,
        values: expect.objectContaining({ po_number: '000124', new_podd: '2026-09-01' }),
      }],
      deletes: [{ id: 8, expected_row_version: 2 }],
    })
  })

  it('requires mapped match fields for update and skip imports', () => {
    expect(validateImportSettings({
      mapping: { po_number: 1 },
      duplicateMode: 'update',
      matchFields: [],
    })).toContain('请选择用于判断重复的匹配字段')

    expect(validateImportSettings({
      mapping: { po_number: 1 },
      duplicateMode: 'skip',
      matchFields: ['salesline'],
    })).toContain('匹配字段必须已经映射来源列')
  })
})
