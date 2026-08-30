import type { BackendTarget } from '../../shared/api/backendClient'
import type {
  ProcessHistoryArchiveStatus,
  ProcessHistoryResultFile,
} from '../../shared/process/processHistory'

export type ShippingPdfReconciliationSourceModuleId =
  | 'shipping-automation'
  | 'xinlongtai-shipping-automation'

export type ShippingPdfReconciliationTriggerMode = 'automatic' | 'manual'

export interface ShippingPdfReconciliationSummary {
  excel_invoice_count: number
  pdf_file_count: number
  matched_count: number
  passed_count: number
  failed_count: number
  shipment_missing_count: number
  missing_pdf_count: number
  unmatched_pdf_count: number
}

export interface ShippingPdfReconciliationRow {
  invoice_number: string
  pdf_file: string
  excel_quantity: string
  pdf_total_quantity: string
  quantity_matches: boolean
  excel_cartons: string
  pdf_total_cartons: string
  cartons_match: boolean
  shipment_number: string
  shipment_present: boolean
  excel_podd_date: string
  pdf_ex_factory_date: string
  date_matches: boolean
  overall_passed: boolean
  errors: string[]
}

export interface ShippingPdfReconciliationResponse {
  success: boolean
  message: string
  request_id: string
  source_module_id: ShippingPdfReconciliationSourceModuleId
  trigger_mode: ShippingPdfReconciliationTriggerMode
  output_file: string
  download_path: string
  history_id?: string
  result_download_path?: string
  result_download_backend_target?: BackendTarget
  result_file_id?: number
  result_file?: ProcessHistoryResultFile
  history_warnings?: string[]
  archive_job_id?: string
  archive_status?: ProcessHistoryArchiveStatus
  archive_message?: string
  summary: ShippingPdfReconciliationSummary
  rows: ShippingPdfReconciliationRow[]
}

export interface ShippingPdfReconciliationOutcome extends ShippingPdfReconciliationResponse {
  downloadUrl: string
}

export interface ShippingPdfReconciliationRequest {
  excelFile: File
  pdfFiles: File[]
  expectedPdfCount?: number
  sourceModuleId: ShippingPdfReconciliationSourceModuleId
  triggerMode: ShippingPdfReconciliationTriggerMode
  sourceBatchId?: string
  sourceAttemptId?: string
  backendBaseUrl?: string
  onUploadProgress?: (percentage: number) => void
}

export interface AutomaticShippingPdfReconciliationInput {
  excelFile: File
  pdfFiles: File[]
  expectedPdfCount?: number
  sourceBatchId?: string
  sourceAttemptId?: string
  backendBaseUrl?: string
}

export interface AutomaticShippingPdfReconciliationPreparation {
  excelName: string
  pdfCount: number
}

export interface ShippingPdfReconciliationPanelExpose {
  beginAutomaticPreparation: (
    input: AutomaticShippingPdfReconciliationPreparation,
  ) => void
  failAutomaticPreparation: (message: string) => void
  runAutomatic: (
    input: AutomaticShippingPdfReconciliationInput,
  ) => Promise<ShippingPdfReconciliationOutcome>
}
