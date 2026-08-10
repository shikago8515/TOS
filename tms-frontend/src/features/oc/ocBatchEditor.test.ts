import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { beforeEach, describe, expect, it, vi } from 'vitest'

const backendMocks = vi.hoisted(() => ({
  postFormData: vi.fn(),
  requestBackendBlob: vi.fn(),
  requestBackendJson: vi.fn(),
}))

vi.mock('../../shared/api/backendClient', () => backendMocks)

import {
  createOcFactory,
  getOcFilters,
  getOcMasterFilterOptions,
  getOcRevision,
  listAllStyles,
  listFactoryCapacities,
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

const factorySelectSource = readFileSync(
  fileURLToPath(new URL('./components/OcFactorySelect.vue', import.meta.url)),
  'utf8',
)
const batchToolbarSource = readFileSync(
  fileURLToPath(new URL('./components/OcBatchToolbar.vue', import.meta.url)),
  'utf8',
)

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

  it('does not create rows when the paste starts beyond the editable columns', () => {
    const rows: EditableRow[] = [
      { factoryCode: '1L8006', month: '2026-08', capacity: '100000' },
    ]
    const createRow = vi.fn(() => ({ factoryCode: '', month: '', capacity: '' }))

    const result = applyClipboardMatrix(
      rows,
      [['ignored'], ['ignored']],
      1,
      3,
      ['factoryCode', 'month', 'capacity'],
      createRow,
    )

    expect(result).toBe(rows)
    expect(createRow).not.toHaveBeenCalled()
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

  it('conservatively updates an existing row when values and original share a reference', () => {
    const sharedValues: DraftValues = {
      factory_code: '1L8006',
      capacity_month: '2026-09',
      capacity_value: 240000,
    }

    expect(
      buildBatchRequest([
        {
          key: 'shared-reference',
          id: 9,
          expectedUpdatedAt: '2026-08-10T10:09:00',
          values: sharedValues,
          original: sharedValues,
          deleted: false,
        },
      ]),
    ).toEqual({
      creates: [],
      updates: [
        {
          id: 9,
          expected_updated_at: '2026-08-10T10:09:00',
          values: sharedValues,
        },
      ],
      deletes: [],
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
    const activeFactory = {
      factory_code: '1L8006',
      factory_name: 'DDSLT',
      is_active: 1,
      updated_at: '2026-08-10T10:04:00',
    }
    const inactiveFactory = { ...activeFactory, is_active: 0 }
    backendMocks.requestBackendJson
      .mockResolvedValueOnce([activeFactory, inactiveFactory])
      .mockResolvedValueOnce(activeFactory)
      .mockResolvedValueOnce(inactiveFactory)
      .mockResolvedValueOnce(activeFactory)
      .mockResolvedValueOnce({
        factories: [],
        seasons: [],
        packs: ['SS26'],
        months: [],
        merchs: [],
      })

    await expect(listOcFactories('dds lt', true)).resolves.toEqual([
      { ...activeFactory, is_active: true },
      { ...inactiveFactory, is_active: false },
    ])
    await expect(
      createOcFactory({ factory_code: '1L8006', factory_name: 'DDSLT' }),
    ).resolves.toEqual({ ...activeFactory, is_active: true })
    await expect(updateOcFactory('A/B', 'Updated Factory')).resolves.toEqual({
      ...inactiveFactory,
      is_active: false,
    })
    await expect(setOcFactoryActive('A/B', false)).resolves.toEqual({
      ...activeFactory,
      is_active: true,
    })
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

  it('maps structured available filters without retaining raw pack objects', async () => {
    const rawPack = { season: 'SS27', pack: 'SS27 RC LIBERTY PACK' }
    backendMocks.requestBackendJson.mockResolvedValue({
      year: 2026,
      factories: [{ factory_code: '1L8006', factory_name: 'DDSLT' }],
      seasons: ['SS26', 'FW26', 'SS27'],
      packs: [rawPack],
      months: ['2026-09'],
    })

    const response = await getOcFilters(2026, ['SS27'])

    expect(response).toEqual({
      year: 2026,
      factories: [{ factory_code: '1L8006', factory_name: 'DDSLT' }],
      seasons: ['SS26', 'FW26', 'SS27'],
      packs: [{ season: 'SS27', pack: 'SS27 RC LIBERTY PACK' }],
      months: ['2026-09'],
    })
    expect(response.packs[0]).not.toBe(rawPack)
    expect(backendMocks.requestBackendJson).toHaveBeenCalledWith({
      path: '/api/oc-available/filters?year=2026&seasons=SS27',
    })
  })

  it('sends repeated all-styles filters with singular compatibility aliases', async () => {
    backendMocks.requestBackendJson.mockResolvedValue({
      items: [],
      total: 0,
      page: 2,
      page_size: 50,
    })

    await listAllStyles({
      page: 2,
      pageSize: 50,
      seasons: ['SS26', 'FW26'],
      packs: ['PACK ONE', 'PACK TWO'],
      factoryCodes: ['F001', 'F002'],
      months: ['2026-09', '2026-10'],
      merchs: ['Amy', 'Bob'],
      pack: 'legacy-pack',
      factoryCode: 'legacy-factory',
      month: '2026-08',
      search: 'needle',
    })

    expect(backendMocks.requestBackendJson).toHaveBeenCalledWith({
      path:
        '/api/oc-master-data/all-styles?page=2&page_size=50&seasons=SS26&seasons=FW26&packs=PACK+ONE&packs=PACK+TWO&factory_codes=F001&factory_codes=F002&months=2026-09&months=2026-10&merchs=Amy&merchs=Bob&pack=legacy-pack&factory_code=legacy-factory&month=2026-08&search=needle',
    })
  })

  it('sends repeated factory-capacity filters with singular compatibility aliases', async () => {
    backendMocks.requestBackendJson.mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      page_size: 50,
    })

    await listFactoryCapacities({
      page: 1,
      pageSize: 50,
      factoryCodes: ['F001', 'F002'],
      months: ['2026-09', '2026-10'],
      factoryCode: 'legacy-factory',
      month: '2026-08',
      search: 'needle',
    })

    expect(backendMocks.requestBackendJson).toHaveBeenCalledWith({
      path:
        '/api/oc-master-data/factory-capacities?page=1&page_size=50&factory_codes=F001&factory_codes=F002&months=2026-09&months=2026-10&factory_code=legacy-factory&month=2026-08&search=needle',
    })
  })
})

describe('OC component source contracts', () => {
  it('normalizes a cleared factory selection and names its emits contract', () => {
    expect(factorySelectSource).toContain('value-on-clear=""')
    expect(factorySelectSource).toContain('interface OcFactorySelectEmits')
    expect(factorySelectSource).toContain('value: string | undefined | null')
    expect(factorySelectSource).toContain("const factoryCode = value ?? ''")
  })

  it('names the batch toolbar emits contract', () => {
    expect(batchToolbarSource).toContain('interface OcBatchToolbarEmits')
    expect(batchToolbarSource).toContain('defineEmits<OcBatchToolbarEmits>()')
  })
})
