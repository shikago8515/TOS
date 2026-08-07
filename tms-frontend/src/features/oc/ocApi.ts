import {
  postFormData,
  requestBackendBlob,
  requestBackendJson,
} from '../../shared/api/backendClient'
import type {
  AllStylePayload,
  AllStyleRecord,
  FactoryCapacityPayload,
  FactoryCapacityRecord,
  ImportResult,
  OcFiltersResponse,
  OcMatrixResponse,
  OcQuery,
  PagedResponse,
  StatusOverridePayload,
} from './ocTypes'

interface AllStylesQuery {
  page: number
  pageSize: number
  pack: string
  factoryCode: string
  month: string
  search: string
}

interface FactoryCapacityQuery {
  page: number
  pageSize: number
  factoryCode: string
  month: string
  search: string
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

export function importReleaseOrders(file: File): Promise<ImportResult> {
  return importOcWorkbook('/api/oc-available/release-orders/import', file)
}

export function exportOcMatrix(query: OcQuery, view: 'detail' | 'summary'): Promise<void> {
  const path = `/api/oc-available/export${buildQuery({
    year: query.year,
    factory_codes: query.factoryCodes,
    packs: query.packs,
    view,
  })}`
  return downloadOcWorkbook(
    path,
    view === 'summary' ? 'oc-available-summary.xlsx' : 'oc-available-detail.xlsx',
  )
}
