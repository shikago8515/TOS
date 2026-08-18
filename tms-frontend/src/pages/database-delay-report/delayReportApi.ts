import {
  postFormData,
  requestBackendBlob,
  requestBackendJson,
} from '../../shared/api/backendClient'
import type {
  DelayReportBatchRequest,
  DelayReportDuplicateMode,
  DelayReportFieldKey,
  DelayReportRecord,
  DetailReasonOption,
  SupplierConfirmed,
} from './delayReportModel'

export interface DelayReportQuery {
  page: number
  pageSize: number
  search?: string
  factoryCodes?: string[]
  poNumbers?: string[]
  newPoddFrom?: string
  newPoddTo?: string
  t2Names?: string[]
  supplierConfirmed?: SupplierConfirmed[]
}

export interface DelayReportPagedResponse {
  items: DelayReportRecord[]
  total: number
  page: number
  page_size: number
}

export interface DelayReportFilterOptions {
  factory_codes: string[]
  po_numbers: string[]
  t2_names: string[]
  supplier_confirmed: SupplierConfirmed[]
  supplier_confirmed_options: SupplierConfirmed[]
  detail_reasons: DetailReasonOption[]
}

export interface WorkbookHeader {
  index: number
  label: string
  sample_value: string
}

export interface WorkbookInspection {
  upload_token: string
  sheets: Array<{ name: string; max_row: number; max_column: number }>
  selected_sheet: {
    name: string
    header_row: number
    max_row: number
    max_column: number
    headers: WorkbookHeader[]
    candidate_header_rows: Array<{ row: number; matches: number; nonempty: number }>
  }
  suggestions: Array<{
    target_field: DelayReportFieldKey
    target_label: string
    source_column: number
    source_header: string
    confidence: 'exact' | 'alias'
  }>
  fingerprint: string
}

export interface DelayReportImportPreviewRequest {
  upload_token: string
  sheet_name: string
  header_row: number
  mapping: Partial<Record<DelayReportFieldKey, number>>
  duplicate_mode: DelayReportDuplicateMode
  match_fields: DelayReportFieldKey[]
}

export interface ImportIssue {
  code: string
  message: string
  row: number | null
  field: DelayReportFieldKey | null
}

export interface DelayReportImportPreview {
  commit_ready: boolean
  summary: { total_rows: number; valid_rows: number; error_rows: number; warning_rows: number }
  rows: Array<{ row_number: number; values: Partial<Record<DelayReportFieldKey, string | number | null>> }>
  errors: ImportIssue[]
  warnings: ImportIssue[]
}

export interface DelayReportImportResult {
  batch_id: string
  created: number
  updated: number
  skipped: number
}

export interface DelayReportMappingProfile {
  id: number
  profile_name: string
  sheet_name: string
  header_row: number
  header_fingerprint: string
  mapping: Partial<Record<DelayReportFieldKey, number>>
  created_at: string
  updated_at: string
}

function buildQuery(values: Record<string, string | number | string[] | undefined>): string {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(values)) {
    if (Array.isArray(value)) value.filter(Boolean).forEach((entry) => params.append(key, entry))
    else if (value !== undefined && value !== '') params.set(key, String(value))
  }
  const query = params.toString()
  return query ? `?${query}` : ''
}

export function listDelayReports(query: DelayReportQuery): Promise<DelayReportPagedResponse> {
  return requestBackendJson({
    path: `/api/delay-reports${buildQuery({
      page: query.page,
      page_size: query.pageSize,
      search: query.search,
      factory_code: query.factoryCodes,
      po_number: query.poNumbers,
      new_podd_from: query.newPoddFrom,
      new_podd_to: query.newPoddTo,
      t2_name: query.t2Names,
      supplier_confirmed: query.supplierConfirmed,
    })}`,
  })
}

export function getDelayReportFilterOptions(): Promise<DelayReportFilterOptions> {
  return requestBackendJson({ path: '/api/delay-reports/filter-options' })
}

export function saveDelayReportBatch(payload: DelayReportBatchRequest): Promise<{ created: number; updated: number; deleted: number }> {
  return requestBackendJson({ method: 'POST', path: '/api/delay-reports/batch', body: payload })
}

export interface DelayReportInspectionSelection {
  sheetName?: string
  headerRow?: number
}

export function inspectDelayReportWorkbook(
  file: File,
  onProgress?: (percentage: number) => void,
  selection: DelayReportInspectionSelection = {},
): Promise<WorkbookInspection> {
  const formData = new FormData()
  formData.append('excel_file', file)
  if (selection.sheetName) formData.append('sheet_name', selection.sheetName)
  if (selection.headerRow) formData.append('header_row', String(selection.headerRow))
  return postFormData({ path: '/api/delay-reports/import/inspect', formData, onProgress })
}

export function previewDelayReportImport(payload: DelayReportImportPreviewRequest): Promise<DelayReportImportPreview> {
  return requestBackendJson({ method: 'POST', path: '/api/delay-reports/import/preview', body: payload })
}

export function commitDelayReportImport(uploadToken: string): Promise<DelayReportImportResult> {
  return requestBackendJson({
    method: 'POST',
    path: '/api/delay-reports/import/commit',
    body: { upload_token: uploadToken },
  })
}

export function listDelayReportMappingProfiles(): Promise<DelayReportMappingProfile[]> {
  return requestBackendJson({ path: '/api/delay-reports/mapping-profiles' })
}

export function saveDelayReportMappingProfile(payload: Omit<DelayReportMappingProfile, 'id' | 'created_at' | 'updated_at'>): Promise<DelayReportMappingProfile> {
  return requestBackendJson({ method: 'POST', path: '/api/delay-reports/mapping-profiles', body: payload })
}

export function deleteDelayReportMappingProfile(profileId: number): Promise<{ deleted: boolean }> {
  return requestBackendJson({ method: 'DELETE', path: `/api/delay-reports/mapping-profiles/${profileId}` })
}

export async function exportDelayReports(query: Omit<DelayReportQuery, 'page' | 'pageSize'>): Promise<void> {
  const path = `/api/delay-reports/export${buildQuery({
    search: query.search,
    factory_code: query.factoryCodes,
    po_number: query.poNumbers,
    new_podd_from: query.newPoddFrom,
    new_podd_to: query.newPoddTo,
    t2_name: query.t2Names,
    supplier_confirmed: query.supplierConfirmed,
  })}`
  const blob = await requestBackendBlob(path)
  const objectUrl = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = objectUrl
  anchor.download = 'delay-report.xlsx'
  anchor.style.display = 'none'
  document.body.append(anchor)
  anchor.click()
  anchor.remove()
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 2500)
}
