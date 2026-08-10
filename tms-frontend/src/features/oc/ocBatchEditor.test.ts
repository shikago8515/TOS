import { beforeEach, describe, expect, it, vi } from 'vitest'

const backendMocks = vi.hoisted(() => ({
  postFormData: vi.fn(),
  requestBackendBlob: vi.fn(),
  requestBackendJson: vi.fn(),
}))

vi.mock('../../shared/api/backendClient', () => backendMocks)

import {
  createOcFactory,
  getOcMasterFilterOptions,
  getOcRevision,
  listOcFactories,
  saveAllStylesBatch,
  saveFactoryCapacitiesBatch,
  saveStatusOverridesBatch,
  setOcFactoryActive,
  updateOcFactory,
} from './ocApi'
import {
  applyClipboardMatrix,
  buildBatchRequest,
  parseClipboardMatrix,
} from './ocBatchEditor'
import type { OcDraftRow } from './ocTypes'

interface EditableRow extends Record<string, unknown> {
  factoryCode: string
  month: string
  capacity: string
}

interface DraftValues {
  factory_code: string
  capacity_month: string
  capacity_value: number
}

describe('OC batch editor', () => {
  it('parses CRLF and LF clipboard rows while retaining intermediate empty cells', () => {
    expect(
      parseClipboardMatrix('1L8006\t2026-09\t230000\r\n1L8012\t2026-09\t200000'),
    ).toEqual([
      ['1L8006', '2026-09', '230000'],
      ['1L8012', '2026-09', '200000'],
    ])
    expect(parseClipboardMatrix('1L8006\t\t230000\n1L8012\t2026-09\t200000')).toEqual([
      ['1L8006', '', '230000'],
      ['1L8012', '2026-09', '200000'],
    ])
  })

  it('removes only trailing clipboard rows that contain no values', () => {
    expect(parseClipboardMatrix('1L8006\t\t230000\n\t\t\n\n')).toEqual([
      ['1L8006', '', '230000'],
    ])
  })

  it('pastes from a middle column and creates rows beyond the current buffer', () => {
    const rows: EditableRow[] = [
      { factoryCode: '1L8006', month: '2026-08', capacity: '100000' },
    ]

    const result = applyClipboardMatrix(
      rows,
      [
        ['2026-09', '230000'],
        ['2026-10', '200000'],
      ],
      0,
      1,
      ['factoryCode', 'month', 'capacity'],
      () => ({ factoryCode: '', month: '', capacity: '' }),
    )

    expect(result).toEqual([
      { factoryCode: '1L8006', month: '2026-09', capacity: '230000' },
      { factoryCode: '', month: '2026-10', capacity: '200000' },
    ])
    expect(rows[0]).toEqual({
      factoryCode: '1L8006',
      month: '2026-08',
      capacity: '100000',
    })
  })

  it('omits unchanged rows and groups creates, updates, and deletes', () => {
    const original: DraftValues = {
      factory_code: '1L8006',
      capacity_month: '2026-09',
      capacity_value: 230000,
    }
    const rows: OcDraftRow<DraftValues>[] = [
      {
        key: 'unchanged',
        id: 1,
        expectedUpdatedAt: '2026-08-10T10:00:00',
        values: { ...original },
        original,
        deleted: false,
      },
      {
        key: 'updated',
        id: 2,
        expectedUpdatedAt: '2026-08-10T10:01:00',
        values: { ...original, capacity_value: 240000 },
        original,
        deleted: false,
      },
      {
        key: 'created',
        values: {
          factory_code: '1L8012',
          capacity_month: '2026-10',
          capacity_value: 200000,
        },
        deleted: false,
      },
      {
        key: 'deleted',
        id: 3,
        expectedUpdatedAt: '2026-08-10T10:02:00',
        values: original,
        original,
        deleted: true,
      },
      {
        key: 'discarded-new-row',
        values: original,
        deleted: true,
      },
    ]

    expect(buildBatchRequest(rows)).toEqual({
      creates: [
        {
          values: {
            factory_code: '1L8012',
            capacity_month: '2026-10',
            capacity_value: 200000,
          },
        },
      ],
      updates: [
        {
          id: 2,
          expected_updated_at: '2026-08-10T10:01:00',
          values: { ...original, capacity_value: 240000 },
        },
      ],
      deletes: [{ id: 3, expected_updated_at: '2026-08-10T10:02:00' }],
    })
  })
})

describe('OC batch API response normalization', () => {
  beforeEach(() => {
    backendMocks.requestBackendJson.mockReset()
  })

  it('maps master-data raw counters into the shared batch response', async () => {
    backendMocks.requestBackendJson.mockResolvedValue({
      created: 2,
      updated: 3,
      deleted: 1,
      revision: 12,
    })

    await expect(
      saveAllStylesBatch({ creates: [], updates: [], deletes: [] }),
    ).resolves.toEqual({
      created_count: 2,
      updated_count: 3,
      deleted_count: 1,
      revision: 12,
    })
    expect(backendMocks.requestBackendJson).toHaveBeenNthCalledWith(1, {
      method: 'POST',
      path: '/api/oc-master-data/all-styles/batch',
      body: { creates: [], updates: [], deletes: [] },
    })
    await expect(
      saveFactoryCapacitiesBatch({ creates: [], updates: [], deletes: [] }),
    ).resolves.toEqual({
      created_count: 2,
      updated_count: 3,
      deleted_count: 1,
      revision: 12,
    })
    expect(backendMocks.requestBackendJson).toHaveBeenNthCalledWith(2, {
      method: 'POST',
      path: '/api/oc-master-data/factory-capacities/batch',
      body: { creates: [], updates: [], deletes: [] },
    })
  })

  it('maps status raw counters with zero created rows', async () => {
    backendMocks.requestBackendJson.mockResolvedValue({
      updated: 4,
      deleted: 2,
      revision: 13,
    })

    await expect(saveStatusOverridesBatch({ cells: [] })).resolves.toEqual({
      created_count: 0,
      updated_count: 4,
      deleted_count: 2,
      revision: 13,
    })
    expect(backendMocks.requestBackendJson).toHaveBeenCalledWith({
      method: 'PUT',
      path: '/api/oc-available/status-overrides/batch',
      body: { cells: [] },
    })
  })

  it('maps the revision timestamp to the shared updated_at field', async () => {
    backendMocks.requestBackendJson.mockResolvedValue({
      revision: 14,
      timestamp: '2026-08-10T10:03:00',
    })

    await expect(getOcRevision()).resolves.toEqual({
      revision: 14,
      updated_at: '2026-08-10T10:03:00',
    })
    expect(backendMocks.requestBackendJson).toHaveBeenCalledWith({
      path: '/api/oc-available/revision',
    })
  })

  it('builds factory listing and management requests through the backend client', async () => {
    backendMocks.requestBackendJson.mockResolvedValue({
      factory_code: '1L8006',
      factory_name: 'DDSLT',
      is_active: true,
      updated_at: '2026-08-10T10:04:00',
    })

    await listOcFactories('dds lt', true)
    await createOcFactory({ factory_code: '1L8006', factory_name: 'DDSLT' })
    await updateOcFactory('A/B', 'Updated Factory')
    await setOcFactoryActive('A/B', false)
    await getOcMasterFilterOptions()

    expect(backendMocks.requestBackendJson).toHaveBeenNthCalledWith(1, {
      path: '/api/oc-master-data/factories?search=dds+lt&include_inactive=true',
    })
    expect(backendMocks.requestBackendJson).toHaveBeenNthCalledWith(2, {
      method: 'POST',
      path: '/api/oc-master-data/factories',
      body: { factory_code: '1L8006', factory_name: 'DDSLT' },
    })
    expect(backendMocks.requestBackendJson).toHaveBeenNthCalledWith(3, {
      method: 'PUT',
      path: '/api/oc-master-data/factories/A%2FB',
      body: { factory_name: 'Updated Factory' },
    })
    expect(backendMocks.requestBackendJson).toHaveBeenNthCalledWith(4, {
      method: 'PATCH',
      path: '/api/oc-master-data/factories/A%2FB/status',
      body: { is_active: false },
    })
    expect(backendMocks.requestBackendJson).toHaveBeenNthCalledWith(5, {
      path: '/api/oc-master-data/filter-options',
    })
  })
})
