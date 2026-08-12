import {
  buildBackendDownloadUrl,
  postFormData,
  type BackendTarget,
} from '../../shared/api/backendClient'
import type {
  ShippingPdfReconciliationOutcome,
  ShippingPdfReconciliationRequest,
  ShippingPdfReconciliationResponse,
} from './shippingPdfReconciliationTypes'

const PROCESS_PATH = '/api/shipping-pdf-reconciliation/process'

export async function processShippingPdfReconciliation(
  request: ShippingPdfReconciliationRequest,
): Promise<ShippingPdfReconciliationOutcome> {
  const formData = new FormData()
  formData.append('excel_file', request.excelFile, request.excelFile.name)
  request.pdfFiles.forEach((file) => formData.append('pdf_files', file, file.name))
  formData.append('source_module_id', request.sourceModuleId)
  formData.append('trigger_mode', request.triggerMode)
  if (request.expectedPdfCount !== undefined) {
    formData.append('expected_pdf_count', String(request.expectedPdfCount))
  }
  if (request.sourceBatchId) formData.append('source_batch_id', request.sourceBatchId)
  if (request.sourceAttemptId) formData.append('source_attempt_id', request.sourceAttemptId)

  const response = await postFormData<ShippingPdfReconciliationResponse>({
    path: PROCESS_PATH,
    formData,
    onProgress: request.onUploadProgress,
    baseUrl: request.backendBaseUrl,
  })
  const downloadPath = response.result_download_path || response.download_path
  const downloadTarget = normalizeBackendTarget(response.result_download_backend_target)
  const downloadUrl = downloadPath
    ? await buildBackendDownloadUrl(downloadPath, downloadTarget, request.backendBaseUrl)
    : ''
  return { ...response, downloadUrl }
}

function normalizeBackendTarget(value: unknown): BackendTarget {
  const normalized = String(value || '').trim().toLowerCase()
  if (normalized === 'local' || normalized === 'remote') return normalized
  return 'default'
}
