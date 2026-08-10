import {
  postFormData,
  requestBackendBlob,
  requestBackendJson,
} from '../../shared/api/backendClient'
import type {
  AllStylePayload,
  AllStyleRecord,
  BatchRequest,
  BatchSaveResponse,
  FactoryCapacityPayload,
  FactoryCapacityRecord,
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
  StatusOverridePayload,
} from './ocTypes'

export interface AllStylesQuery {
  page: number
  pageSize: number
  seasons?: string[]
  packs?: string[]
  factoryCodes?: string[]
  months?: string[]
  merchs?: string[]
  pack: string
  factoryCode: string
  month: string
  search: string
}

export interface FactoryCapacityQuery {
  page: number
  pageSize: number
  factoryCodes?: string[]
  months?: string[]
  factoryCode: string
  month: string
  search: string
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

interface OcRevisionRawResponse {
  revision: number
  timestamp: string | null
}

interface OcFactoryRawRecord {
  factory_code: string
  factory_name: string
  is_active: boolean | 0 | 1
  updated_at: string
}

interface OcFiltersRawResponse {
  year: number
  factories: Array<{ factory_code: string; factory_name: string }>
  seasons: string[]
  packs: OcPackOption[]
  months: string[]
}

function buildQuery(
  values: Record<string, string | number | string[] | undefined>,
): string {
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

export function listAllStyles(query: AllStylesQuery): Promise<PagedResponse<AllStyleRecord>> {
  return requestBackendJson({
    path: `/api/oc-master-data/all-styles${buildQuery({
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
    })}`,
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

export function listFactoryCapacities(
  query: FactoryCapacityQuery,
): Promise<PagedResponse<FactoryCapacityRecord>> {
  return requestBackendJson({
    path: `/api/oc-master-data/factory-capacities${buildQuery({
      page: query.page,
      page_size: query.pageSize,
      factory_codes: query.factoryCodes,
      months: query.months,
      factory_code: query.factoryCode,
      month: query.month,
      search: query.search,
    })}`,
  })
}

export function createFactoryCapacity(
  payload: FactoryCapacityPayload,
): Promise<FactoryCapacityRecord> {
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

export async function saveAllStylesBatch(
  payload: BatchRequest<AllStylePayload>,
): Promise<BatchSaveResponse> {
  const response = await requestBackendJson<MasterBatchSaveRawResponse>({
    method: 'POST',
    path: '/api/oc-master-data/all-styles/batch',
    body: payload,
  })
  return normalizeMasterBatchResponse(response)
}

export async function saveFactoryCapacitiesBatch(
  payload: BatchRequest<FactoryCapacityPayload>,
): Promise<BatchSaveResponse> {
  const response = await requestBackendJson<MasterBatchSaveRawResponse>({
    method: 'POST',
    path: '/api/oc-master-data/factory-capacities/batch',
    body: payload,
  })
  return normalizeMasterBatchResponse(response)
}

export async function listOcFactories(
  search = '',
  includeInactive = false,
): Promise<OcFactoryRecord[]> {
  const response = await requestBackendJson<OcFactoryRawRecord[]>({
    path: `/api/oc-master-data/factories${buildQuery({
      search,
      include_inactive: includeInactive ? 'true' : undefined,
    })}`,
  })
  return response.map(normalizeFactoryRecord)
}

export async function createOcFactory(payload: {
  factory_code: string
  factory_name: string
}): Promise<OcFactoryRecord> {
  const response = await requestBackendJson<OcFactoryRawRecord>({
    method: 'POST',
    path: '/api/oc-master-data/factories',
    body: payload,
  })
  return normalizeFactoryRecord(response)
}

export async function updateOcFactory(
  factoryCode: string,
  factoryName: string,
): Promise<OcFactoryRecord> {
  const response = await requestBackendJson<OcFactoryRawRecord>({
    method: 'PUT',
    path: `/api/oc-master-data/factories/${encodeURIComponent(factoryCode)}`,
    body: { factory_name: factoryName },
  })
  return normalizeFactoryRecord(response)
}

export async function setOcFactoryActive(
  factoryCode: string,
  isActive: boolean,
): Promise<OcFactoryRecord> {
  const response = await requestBackendJson<OcFactoryRawRecord>({
    method: 'PATCH',
    path: `/api/oc-master-data/factories/${encodeURIComponent(factoryCode)}/status`,
    body: { is_active: isActive },
  })
  return normalizeFactoryRecord(response)
}

export function getOcMasterFilterOptions(): Promise<OcMasterFilterOptions> {
  return requestBackendJson<OcMasterFilterOptions>({
    path: '/api/oc-master-data/filter-options',
  })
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

export async function getOcFilters(
  year: number,
  seasons: string[] = [],
): Promise<OcFiltersResponse> {
  const response = await requestBackendJson<OcFiltersRawResponse>({
    path: `/api/oc-available/filters${buildQuery({ year, seasons })}`,
  })
  return {
    year: response.year,
    factories: response.factories.map((factory) => ({ ...factory })),
    seasons: [...response.seasons],
    packs: response.packs.map((pack) => ({ ...pack })),
    months: [...response.months],
  }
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
    updated_at: response.timestamp ?? '',
  }
}

export function saveStatusOverride(payload: StatusOverridePayload): Promise<StatusOverridePayload> {
  return requestBackendJson({
    method: 'PUT',
    path: '/api/oc-available/status-overrides',
    body: payload,
  })
}

export async function saveStatusOverridesBatch(
  payload: StatusOverrideBatchRequest,
): Promise<BatchSaveResponse> {
  const response = await requestBackendJson<StatusBatchSaveRawResponse>({
    method: 'PUT',
    path: '/api/oc-available/status-overrides/batch',
    body: payload,
  })
  return normalizeStatusBatchResponse(response)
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
