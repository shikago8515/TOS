import {
  postFormData,
  requestBackendBlob,
  requestBackendJson,
} from '../../shared/api/backendClient'
import type {
  AllStylePayload,
  AllStyleRecord,
  AllStyleSummaryResponse,
  AllStyleBatchPayload,
  AllStyleBatchResult,
  AllStyleFilterOptions,
  FactoryDirectoryRecord,
  FactoryDirectoryBatchResult,
  FactoryDirectoryDeleteResult,
  FactoryCapacityPayload,
  FactoryCapacityRecord,
  FactoryCapacityBatchPayload,
  FactoryCapacityFilterOptions,
  ImportResult,
  OcFiltersResponse,
  OcMatrixResponse,
  OcQuery,
  PagedResponse,
  StatusOverridePayload,
  StatusOverrideBatchResult,
} from './ocTypes'

interface AllStylesQuery {
  page: number
  pageSize: number
  packs: string[]
  seasons: string[]
  factoryCodes: string[]
  factoryNames: string[]
  merches: string[]
  months: string[]
  search: string
}

interface FactoryCapacityQuery {
  page: number
  pageSize: number
  factoryCodes: string[]
  factoryNames: string[]
  months: string[]
  search: string
}

interface AllStylesSummaryQuery extends AllStylesQuery {
  groupBy: string[]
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

export function listAllStyles(query: AllStylesQuery): Promise<PagedResponse<AllStyleRecord>> {
  return requestBackendJson({
    path: `/api/oc-master-data/all-styles${buildQuery({
      page: query.page,
      page_size: query.pageSize,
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

export function saveAllStylesBatch(payload: AllStyleBatchPayload): Promise<AllStyleBatchResult> {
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

export function createFactoryDirectory(
  payload: FactoryDirectoryRecord,
): Promise<FactoryDirectoryRecord> {
  return requestBackendJson({
    method: 'POST',
    path: '/api/oc-master-data/factories',
    body: payload,
  })
}

export function saveFactoryDirectoryBatch(
  items: FactoryDirectoryRecord[],
): Promise<FactoryDirectoryBatchResult> {
  return requestBackendJson({
    method: 'POST',
    path: '/api/oc-master-data/factories/batch',
    body: { items },
  })
}

export function deleteFactoryDirectory(
  factoryCode: string,
): Promise<FactoryDirectoryDeleteResult> {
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

export function listFactoryCapacities(
  query: FactoryCapacityQuery,
): Promise<PagedResponse<FactoryCapacityRecord>> {
  return requestBackendJson({
    path: `/api/oc-master-data/factory-capacities${buildQuery({
      page: query.page,
      page_size: query.pageSize,
      factory_code: query.factoryCodes,
      factory_name: query.factoryNames,
      month: query.months,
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

export function saveFactoryCapacitiesBatch(
  payload: FactoryCapacityBatchPayload,
): Promise<AllStyleBatchResult> {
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

export function getOcFilters(year: number): Promise<OcFiltersResponse> {
  return requestBackendJson({ path: `/api/oc-available/filters?year=${year}` })
}

export function getOcMatrix(query: OcQuery): Promise<OcMatrixResponse> {
  return requestBackendJson({
    path: `/api/oc-available/matrix${buildQuery({
      year: query.year,
      factory_codes: query.factoryCodes,
      packs: query.packs,
      months: query.months,
    })}`,
  })
}

export function saveStatusOverride(payload: StatusOverridePayload): Promise<StatusOverridePayload> {
  return requestBackendJson({
    method: 'PUT',
    path: '/api/oc-available/status-overrides',
    body: payload,
  })
}

export function saveStatusOverridesBatch(
  items: StatusOverridePayload[],
): Promise<StatusOverrideBatchResult> {
  return requestBackendJson({
    method: 'PUT',
    path: '/api/oc-available/status-overrides/batch',
    body: { items },
  })
}

export function importReleaseOrders(file: File): Promise<ImportResult> {
  return importOcWorkbook('/api/oc-available/release-orders/import', file)
}

export function exportOcMatrix(query: OcQuery, view: 'detail' | 'summary'): Promise<void> {
  const path = `/api/oc-available/export${buildQuery({
    year: query.year,
    factory_codes: query.factoryCodes,
    packs: query.packs,
    months: query.months,
    view,
  })}`
  return downloadOcWorkbook(
    path,
    view === 'summary' ? 'oc-available-summary.xlsx' : 'oc-available-detail.xlsx',
  )
}
