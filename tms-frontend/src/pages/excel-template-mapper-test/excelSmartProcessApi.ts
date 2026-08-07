import {
  postFormData,
  requestBackendJson,
  type BackendTarget,
} from '../../shared/api/backendClient'
import type { ProcessHistoryResultFile } from '../../shared/process/processHistory'

export type ExcelSmartFileStatus = 'valid' | 'invalid'
export type ExcelSmartConfidenceLevel = 'high' | 'medium' | 'low'
export type ExcelSmartCandidateStatus = 'ready' | 'incomplete' | 'ambiguous'

export interface ExcelSmartFile {
  file_id: string
  filename: string
  size: number
  extension: string
  status: ExcelSmartFileStatus
  warnings: string[]
}

export interface ExcelSmartRole {
  role_id: string
  label: string
  required: boolean
  multiple: boolean
  min_count: number
  max_count: number
  assigned_file_ids: string[]
  missing: boolean
}

export interface ExcelSmartParameterOption {
  value: string
  label: string
}

export interface ExcelSmartParameter {
  id: string
  label: string
  type: 'date' | 'select' | 'text'
  required: boolean
  default_value: string
  options: ExcelSmartParameterOption[]
}

export interface ExcelSmartCandidate {
  module_id: string
  module_name: string
  confidence: number
  confidence_level: ExcelSmartConfidenceLevel
  status: ExcelSmartCandidateStatus
  reasons: string[]
  roles: ExcelSmartRole[]
  parameter_schema: ExcelSmartParameter[]
}

export interface ExcelSmartDetectionResponse {
  detection_id: string
  expires_at: string
  files: ExcelSmartFile[]
  candidates: ExcelSmartCandidate[]
  selected_module_id: string
}

export interface ExcelSmartDetectionOptions {
  preferredModuleId?: string
}

export interface ExcelSmartRoleAssignment {
  role_id: string
  file_ids: string[]
}

export interface ExcelSmartDispatchRequest {
  detection_id: string
  module_id: string
  role_assignments: ExcelSmartRoleAssignment[]
  parameters: Record<string, string>
}

export interface ExcelSmartSummaryItem {
  label: string
  value: string
  note?: string
}

export interface ExcelSmartDispatchResponse {
  success: boolean
  message: string
  module_id: string
  module_name: string
  request_id: string
  output_file: string
  summary: ExcelSmartSummaryItem[]
  warnings: string[]
  logs: string[]
  duration_ms: number
  timings_ms: Record<string, number>
  history_id?: string
  result_file_id?: number
  result_download_path?: string
  result_download_backend_target?: BackendTarget
  result_file?: ProcessHistoryResultFile
  history_warnings: string[]
  archive_job_id?: string
  archive_status: ExcelSmartArchiveStatus
  archive_message: string
}

export type ExcelSmartArchiveStatus =
  | 'queued'
  | 'processing'
  | 'retry_wait'
  | 'waiting_config'
  | 'completed'
  | 'partial_failed'
  | 'failed'

export interface ExcelSmartArchiveStatusResponse {
  request_id: string
  status: ExcelSmartArchiveStatus
  message: string
  source_files: {
    total: number
    completed: number
    failed: number
  }
  result_status: string
  attempts: number
  next_retry_at: string
  result_file_id?: number
  result_download_path?: string
  result_download_backend_target?: BackendTarget
  result_file?: ProcessHistoryResultFile
  history_warnings: string[]
}

export async function detectExcelSmartBusiness(
  files: File[],
  onProgress?: (percentage: number) => void,
  options: ExcelSmartDetectionOptions = {},
): Promise<ExcelSmartDetectionResponse> {
  const formData = new FormData()
  for (const file of files) {
    formData.append('files', file)
  }
  const preferredModuleId = options.preferredModuleId?.trim()
  if (preferredModuleId) {
    formData.append('preferred_module_id', preferredModuleId)
  }

  return postFormData<ExcelSmartDetectionResponse>({
    path: '/api/excel-template-mapper/detect',
    formData,
    onProgress,
  })
}

export async function dispatchExcelSmartBusiness(
  body: ExcelSmartDispatchRequest,
): Promise<ExcelSmartDispatchResponse> {
  return requestBackendJson<ExcelSmartDispatchResponse>({
    method: 'POST',
    path: '/api/excel-template-mapper/dispatch',
    body,
    timeoutMs: 0,
  })
}

export async function deleteExcelSmartDetection(detectionId: string): Promise<void> {
  await requestBackendJson<Record<string, never>>({
    method: 'DELETE',
    path: `/api/excel-template-mapper/detections/${encodeURIComponent(detectionId)}`,
  })
}

export async function getExcelSmartArchiveStatus(
  requestId: string,
): Promise<ExcelSmartArchiveStatusResponse> {
  return requestBackendJson<ExcelSmartArchiveStatusResponse>({
    path: `/api/excel-template-mapper/archive-jobs/${encodeURIComponent(requestId)}`,
  })
}

export async function retryExcelSmartArchive(
  requestId: string,
): Promise<ExcelSmartArchiveStatusResponse> {
  return requestBackendJson<ExcelSmartArchiveStatusResponse>({
    method: 'POST',
    path: `/api/excel-template-mapper/archive-jobs/${encodeURIComponent(requestId)}/retry`,
  })
}
