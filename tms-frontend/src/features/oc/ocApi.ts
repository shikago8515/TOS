import {
  postFormData,
  requestBackendBlob,
  requestBackendJson,
} from '../../shared/api/backendClient'
import type {
  AllStyleBatchPayload,
  AllStyleBatchResult,
  AllStyleFilterOptions,
  AllStylePayload,
  AllStyleRecord,
  AllStyleSummaryResponse,
  BatchRequest,
  BatchSaveResponse,
  FactoryCapacityBatchPayload,
  FactoryCapacityFilterOptions,
  FactoryCapacityPayload,
  FactoryCapacityRecord,
  FactoryDirectoryBatchResult,
  FactoryDirectoryDeleteResult,
  FactoryDirectoryRecord,
  ImportResult,
  OcFactoryRecord,
  OcFiltersResponse,
  OcMasterFilterOptions,
  OcMatrixResponse,
  OcPackOption,
  OcQuery,
  OcRevisionResponse,
  PagedResponse,
  StatusOverrideBatchRequest,
  StatusOverrideBatchResult,
  StatusOverridePayload,
} from './ocTypes'

export interface AllStylesQuery {
  page: number
  pageSize: number
  packs?: string[]
  seasons?: string[]
  factoryCodes?: string[]
  factoryNames?: string[]
  merches?: string[]
  merchs?: string[]
  months?: string[]
  search?: string
  pack?: string
  factoryCode?: string
  month?: string
}

export interface FactoryCapacityQuery {
  page: number
  pageSize: number
  factoryCodes?: string[]
  factoryNames?: string[]
  months?: string[]
  search?: string
  factoryCode?: string
  month?: string
}

interface AllStylesSummaryQuery extends AllStylesQuery {
  groupBy: string[]
}

interface MasterBatchSaveRawResponse {
  created: number
  updated: number
  deleted: number
  revision: number
}

interface StatusBatchSaveRawResponse {
  updated: number
  deleted: number
  revision: number
}

interface OcFactoryRawRecord {
  factory_code: string
  factory_name: string
  is_active: boolean | number
  updated_at: string
}

interface OcRevisionRawResponse {
  revision: number
  timestamp?: string
  updated_at?: string
}

interface OcFiltersRawResponse {
  year: number
  factories: Array<{ factory_code: string; factory_name: string }>
  seasons: string[]
  packs: Array<string | OcPackOption>
  months?: string[]
  pack_options?: OcPackOption[]
  default_packs?: string[]
}

type QueryValue = string | number | boolean | string[] | undefined

function buildQuery(values: Record<string, QueryValue>): string {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(values)) {
    if (Array.isArray(value)) {
      value.filter(Boolean).forEach((entry) => params.append(key, entry))
    } else if (value !== undefined && value !== '') {
      params.set(key, String(value))
    }
  }
  const query = params.toString()
  return query ? `?${query}` : ''
}

function saveBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  anchor.style.display = 'none'
  document.body.append(anchor)
  anchor.click()
  anchor.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 2500)
}

function normalizeMasterBatchResponse(response: MasterBatchSaveRawResponse): BatchSaveResponse {
  return {
    created_count: response.created,
    updated_count: response.updated,
    deleted_count: response.deleted,
    revision: response.revision,
  }
}

function normalizeStatusBatchResponse(response: StatusBatchSaveRawResponse): BatchSaveResponse {
  return {
    created_count: 0,
    updated_count: response.updated,
    deleted_count: response.deleted,
    revision: response.revision,
  }
}

function normalizeFactoryRecord(record: OcFactoryRawRecord): OcFactoryRecord {
  return {
    factory_code: record.factory_code,
    factory_name: record.factory_name,
    is_active: Boolean(record.is_active),
    updated_at: record.updated_at,
  }
}

function usesWorkbookAllStylesQuery(query: AllStylesQuery): boolean {
  return query.factoryNames !== undefined || query.merches !== undefined
}

function usesWorkbookFactoryQuery(query: FactoryCapacityQuery): boolean {
  return query.factoryNames !== undefined
}

export function listAllStyles(query: AllStylesQuery): Promise<PagedResponse<AllStyleRecord>> {
  const values = usesWorkbookAllStylesQuery(query)
    ? {
        page: query.page,
        page_size: query.pageSize,
        pack: query.packs,
        season: query.seasons,
        factory_code: query.factoryCodes,
        factory_name: query.factoryNames,
        merch: query.merches,
        month: query.months,
        search: query.search,
      }
    : {
        page: query.page,
        page_size: query.pageSize,
        seasons: query.seasons,
        packs: query.packs,
        factory_codes: query.factoryCodes,
        months: query.months,
        merchs: query.merchs,
        pack: query.pack,
        factory_code: query.factoryCode,
        month: query.month,
        search: query.search,
      }
  return requestBackendJson({
    path: `/api/oc-master-data/all-styles${buildQuery(values)}`,
  })
}

export function createAllStyle(payload: AllStylePayload): Promise<AllStyleRecord> {
  return requestBackendJson({ method: 'POST', path: '/api/oc-master-data/all-styles', body: payload })
}

export function updateAllStyle(id: number, payload: AllStylePayload): Promise<AllStyleRecord> {
  return requestBackendJson({ method: 'PUT', path: `/api/oc-master-data/all-styles/${id}`, body: payload })
}

export function deleteAllStyle(id: number): Promise<{ ok: boolean }> {
  return requestBackendJson({ method: 'DELETE', path: `/api/oc-master-data/all-styles/${id}` })
}

export function listAllStylesSummary(query: AllStylesSummaryQuery): Promise<AllStyleSummaryResponse> {
  return requestBackendJson({
    path: `/api/oc-master-data/all-styles/summary${buildQuery({
      page: query.page,
      page_size: query.pageSize,
      group_by: query.groupBy,
      pack: query.packs,
      season: query.seasons,
      factory_code: query.factoryCodes,
      factory_name: query.factoryNames,
      merch: query.merches,
      month: query.months,
      search: query.search,
    })}`,
  })
}

export function saveAllStylesBatch(payload: AllStyleBatchPayload): Promise<AllStyleBatchResult>
export function saveAllStylesBatch(payload: BatchRequest<AllStylePayload>): Promise<BatchSaveResponse>
export async function saveAllStylesBatch(
  payload: AllStyleBatchPayload | BatchRequest<AllStylePayload>,
): Promise<AllStyleBatchResult | BatchSaveResponse> {
  if ('creates' in payload) {
    const response = await requestBackendJson<MasterBatchSaveRawResponse>({
      method: 'POST',
      path: '/api/oc-master-data/all-styles/batch',
      body: payload,
    })
    return normalizeMasterBatchResponse(response)
  }
  return requestBackendJson({
    method: 'POST',
    path: '/api/oc-master-data/all-styles/batch',
    body: payload,
  })
}

export function getAllStyleFilterOptions(): Promise<AllStyleFilterOptions> {
  return requestBackendJson({ path: '/api/oc-master-data/all-styles/filter-options' })
}

export function listFactoryDirectory(): Promise<FactoryDirectoryRecord[]> {
  return requestBackendJson({ path: '/api/oc-master-data/factories' })
}

export function createFactoryDirectory(payload: FactoryDirectoryRecord): Promise<FactoryDirectoryRecord> {
  return requestBackendJson({
    method: 'POST',
    path: '/api/oc-master-data/factories',
    body: payload,
  })
}

export function saveFactoryDirectoryBatch(items: FactoryDirectoryRecord[]): Promise<FactoryDirectoryBatchResult> {
  return requestBackendJson({
    method: 'POST',
    path: '/api/oc-master-data/factories/batch',
    body: { items },
  })
}

export function deleteFactoryDirectory(factoryCode: string): Promise<FactoryDirectoryDeleteResult> {
  return requestBackendJson({
    method: 'DELETE',
    path: `/api/oc-master-data/factories/${encodeURIComponent(factoryCode)}`,
  })
}

export function updateFactoryDirectory(
  factoryCode: string,
  payload: FactoryDirectoryRecord,
): Promise<FactoryDirectoryRecord> {
  return requestBackendJson({
    method: 'PUT',
    path: `/api/oc-master-data/factories/${encodeURIComponent(factoryCode)}`,
    body: payload,
  })
}

export async function listOcFactories(search = '', includeInactive = false): Promise<OcFactoryRecord[]> {
  const response = await requestBackendJson<OcFactoryRawRecord[]>({
    path: `/api/oc-master-data/factories${buildQuery({
      search,
      include_inactive: includeInactive || undefined,
    })}`,
  })
  return response.map(normalizeFactoryRecord)
}

export async function createOcFactory(
  payload: Pick<OcFactoryRecord, 'factory_code' | 'factory_name'>,
): Promise<OcFactoryRecord> {
  const response = await requestBackendJson<OcFactoryRawRecord>({
    method: 'POST',
    path: '/api/oc-master-data/factories',
    body: payload,
  })
  return normalizeFactoryRecord(response)
}

export async function updateOcFactory(factoryCode: string, factoryName: string): Promise<OcFactoryRecord> {
  const response = await requestBackendJson<OcFactoryRawRecord>({
    method: 'PUT',
    path: `/api/oc-master-data/factories/${encodeURIComponent(factoryCode)}`,
    body: { factory_name: factoryName },
  })
  return normalizeFactoryRecord(response)
}

export async function setOcFactoryActive(factoryCode: string, isActive: boolean): Promise<OcFactoryRecord> {
  const response = await requestBackendJson<OcFactoryRawRecord>({
    method: 'PATCH',
    path: `/api/oc-master-data/factories/${encodeURIComponent(factoryCode)}/status`,
    body: { is_active: isActive },
  })
  return normalizeFactoryRecord(response)
}

export function getOcMasterFilterOptions(): Promise<OcMasterFilterOptions> {
  return requestBackendJson({ path: '/api/oc-master-data/filter-options' })
}

export function listFactoryCapacities(
  query: FactoryCapacityQuery,
): Promise<PagedResponse<FactoryCapacityRecord>> {
  const values = usesWorkbookFactoryQuery(query)
    ? {
        page: query.page,
        page_size: query.pageSize,
        factory_code: query.factoryCodes,
        factory_name: query.factoryNames,
        month: query.months,
        search: query.search,
      }
    : {
        page: query.page,
        page_size: query.pageSize,
        factory_codes: query.factoryCodes,
        months: query.months,
        factory_code: query.factoryCode,
        month: query.month,
        search: query.search,
      }
  return requestBackendJson({
    path: `/api/oc-master-data/factory-capacities${buildQuery(values)}`,
  })
}

export function createFactoryCapacity(payload: FactoryCapacityPayload): Promise<FactoryCapacityRecord> {
  return requestBackendJson({
    method: 'POST',
    path: '/api/oc-master-data/factory-capacities',
    body: payload,
  })
}

export function updateFactoryCapacity(
  id: number,
  payload: FactoryCapacityPayload,
): Promise<FactoryCapacityRecord> {
  return requestBackendJson({
    method: 'PUT',
    path: `/api/oc-master-data/factory-capacities/${id}`,
    body: payload,
  })
}

export function deleteFactoryCapacity(id: number): Promise<{ ok: boolean }> {
  return requestBackendJson({
    method: 'DELETE',
    path: `/api/oc-master-data/factory-capacities/${id}`,
  })
}

export function saveFactoryCapacitiesBatch(
  payload: FactoryCapacityBatchPayload,
): Promise<AllStyleBatchResult>
export function saveFactoryCapacitiesBatch(
  payload: BatchRequest<FactoryCapacityPayload>,
): Promise<BatchSaveResponse>
export async function saveFactoryCapacitiesBatch(
  payload: FactoryCapacityBatchPayload | BatchRequest<FactoryCapacityPayload>,
): Promise<AllStyleBatchResult | BatchSaveResponse> {
  if ('creates' in payload) {
    const response = await requestBackendJson<MasterBatchSaveRawResponse>({
      method: 'POST',
      path: '/api/oc-master-data/factory-capacities/batch',
      body: payload,
    })
    return normalizeMasterBatchResponse(response)
  }
  return requestBackendJson({
    method: 'POST',
    path: '/api/oc-master-data/factory-capacities/batch',
    body: payload,
  })
}

export function getFactoryCapacityFilterOptions(): Promise<FactoryCapacityFilterOptions> {
  return requestBackendJson({ path: '/api/oc-master-data/factory-capacities/filter-options' })
}

export function importOcWorkbook(path: string, file: File): Promise<ImportResult> {
  const formData = new FormData()
  formData.append('file', file)
  return postFormData({ path, formData })
}

export async function downloadOcWorkbook(path: string, filename: string): Promise<void> {
  const blob = await requestBackendBlob(path)
  saveBlob(blob, filename)
}

export async function getOcFilters(year: number, seasons: string[] = []): Promise<OcFiltersResponse> {
  const response = await requestBackendJson<OcFiltersRawResponse>({
    path: `/api/oc-available/filters${buildQuery({ year, seasons })}`,
  })
  const structuredPacks = response.packs.filter(
    (pack): pack is OcPackOption => typeof pack !== 'string',
  )
  const filters: OcFiltersResponse = {
    year: response.year,
    factories: response.factories.map((factory) => ({ ...factory })),
    seasons: [...response.seasons],
    packs: (response.pack_options ?? structuredPacks).map((pack) => ({ ...pack })),
    months: [...(response.months ?? [])],
  }
  if (response.pack_options !== undefined || response.default_packs !== undefined) {
    filters.pack_options = (response.pack_options ?? structuredPacks).map((pack) => ({ ...pack }))
    filters.default_packs = [...(response.default_packs ?? [])]
  }
  return filters
}

export function getOcMatrix(query: OcQuery): Promise<OcMatrixResponse> {
  return requestBackendJson({
    path: `/api/oc-available/matrix${buildQuery({
      year: query.year,
      factory_codes: query.factoryCodes,
      seasons: query.seasons,
      packs: query.packs,
      months: query.months,
      sort_by: query.sortBy,
      sort_order: query.sortOrder,
    })}`,
  })
}

export async function getOcRevision(): Promise<OcRevisionResponse> {
  const response = await requestBackendJson<OcRevisionRawResponse>({
    path: '/api/oc-available/revision',
  })
  return {
    revision: response.revision,
    updated_at: response.timestamp ?? response.updated_at ?? '',
  }
}

export function saveStatusOverride(payload: StatusOverridePayload): Promise<StatusOverridePayload> {
  return requestBackendJson({
    method: 'PUT',
    path: '/api/oc-available/status-overrides',
    body: payload,
  })
}

export function saveStatusOverridesBatch(
  payload: StatusOverridePayload[],
): Promise<StatusOverrideBatchResult>
export function saveStatusOverridesBatch(
  payload: StatusOverrideBatchRequest,
): Promise<BatchSaveResponse>
export async function saveStatusOverridesBatch(
  payload: StatusOverridePayload[] | StatusOverrideBatchRequest,
): Promise<StatusOverrideBatchResult | BatchSaveResponse> {
  const body = Array.isArray(payload) ? { items: payload } : payload
  if (!Array.isArray(payload)) {
    const response = await requestBackendJson<StatusBatchSaveRawResponse>({
      method: 'PUT',
      path: '/api/oc-available/status-overrides/batch',
      body,
    })
    return normalizeStatusBatchResponse(response)
  }
  return requestBackendJson({
    method: 'PUT',
    path: '/api/oc-available/status-overrides/batch',
    body,
  })
}

export function importReleaseOrders(file: File): Promise<ImportResult> {
  return importOcWorkbook('/api/oc-available/release-orders/import', file)
}

export function exportOcMatrix(query: OcQuery, view: 'detail' | 'summary'): Promise<void> {
  const path = `/api/oc-available/export${buildQuery({
    year: query.year,
    factory_codes: query.factoryCodes,
    seasons: query.seasons,
    packs: query.packs,
    months: query.months,
    sort_by: query.sortBy,
    sort_order: query.sortOrder,
    view,
  })}`
  return downloadOcWorkbook(
    path,
    view === 'summary' ? 'oc-available-summary.xlsx' : 'oc-available-detail.xlsx',
  )
}
