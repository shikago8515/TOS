import { describe, expect, it } from 'vitest'

import type { AllStyleRecord, OcFactoryRecord } from '../../features/oc/ocTypes'
import {
  applyAllStylesPaste,
  createAllStyleDraftRows,
  markAllStyleConflicts,
  resolveAllStylesRevisionAction,
  validateAllStyleDraftRows,
} from './DatabaseAllStylesPage.vue'

const factory: OcFactoryRecord = {
  factory_code: '1L8006',
  factory_name: 'DDSLT',
  is_active: true,
  updated_at: '2026-08-10T10:00:00',
}

const record: AllStyleRecord = {
  id: 7,
  pack: 'SS27 RC',
  season: 'SS27',
  working_number: 'WN-001',
  factory_code: factory.factory_code,
  factory_name: factory.factory_name,
  merch: 'JANE',
  fc_month: '2026-09',
  fc_quantity: 1200,
  updated_at: '2026-08-10T10:01:00',
}

describe('DatabaseAllStylesPage batch behavior', () => {
  it('creates a deep-cloned draft that cannot mutate loaded records', () => {
    const records = [{ ...record }]
    const draft = createAllStyleDraftRows(records)

    draft[0].values.pack = 'FW27 RC'
    draft[0].values.fc_quantity = 2400

    expect(records[0].pack).toBe('SS27 RC')
    expect(records[0].fc_quantity).toBe(1200)
    expect(draft[0].original).toEqual({
      pack: 'SS27 RC',
      season: 'SS27',
      working_number: 'WN-001',
      factory_code: '1L8006',
      factory_name: 'DDSLT',
      merch: 'JANE',
      fc_month: '2026-09',
      fc_quantity: 1200,
    })
    expect(draft[0].values).not.toBe(draft[0].original)
  })

  it('accepts an empty FC pair and reports the exact half-complete cells', () => {
    const draft = createAllStyleDraftRows([{ ...record, fc_month: null, fc_quantity: null }])
    expect(validateAllStyleDraftRows(draft)).toEqual({})

    draft[0].values.fc_month = '2026-10'
    expect(validateAllStyleDraftRows(draft)).toEqual({
      'record-7': {
        fc_quantity: 'FC Quantity 必须与 FC Month 同时填写或同时为空。',
      },
    })

    draft[0].values.fc_month = null
    draft[0].values.fc_quantity = 3000
    expect(validateAllStyleDraftRows(draft)).toEqual({
      'record-7': {
        fc_month: 'FC Month 必须与 FC Quantity 同时填写或同时为空。',
      },
    })
  })

  it('pastes a matrix from the focused cell, expands rows, and synchronizes factory names', () => {
    const draft = createAllStyleDraftRows([record])
    const pasted = applyAllStylesPaste(
      draft,
      '1L8006\tDDSLT\tJESSICA\t2026-10\t3400\n1L8006\tignored\tERIC\t\t',
      0,
      'factory_code',
      [factory],
    )

    expect(pasted).toHaveLength(2)
    expect(pasted[0].values).toMatchObject({
      factory_code: '1L8006',
      factory_name: 'DDSLT',
      merch: 'JESSICA',
      fc_month: '2026-10',
      fc_quantity: 3400,
    })
    expect(pasted[1].values).toMatchObject({
      factory_code: '1L8006',
      factory_name: 'DDSLT',
      merch: 'ERIC',
      fc_month: null,
      fc_quantity: null,
    })
  })

  it('preserves draft values and marks changed persisted rows after a 409 conflict', () => {
    const draft = createAllStyleDraftRows([record])
    draft[0].values.merch = 'UPDATED'

    const conflict = markAllStyleConflicts(draft)

    expect(conflict.rows[0].values.merch).toBe('UPDATED')
    expect(conflict.rows).not.toBe(draft)
    expect(conflict.conflictRowKeys).toEqual(new Set(['record-7']))
  })

  it('shows a reload banner for dirty revisions and reloads only clean data', () => {
    expect(resolveAllStylesRevisionAction(4, 5, true)).toBe('banner')
    expect(resolveAllStylesRevisionAction(4, 5, false)).toBe('reload')
    expect(resolveAllStylesRevisionAction(5, 5, true)).toBe('none')
  })
})
