import { postFormData } from '../../shared/api/backendClient'
import type { ProcessHistoryResultFile } from '../../shared/process/processHistory'

export interface JaneFinishedGoodsMergeProcessRequest {
  originalFile: File
  newOrderFile: File
  orderDate: string
}

export interface JaneFinishedGoodsMergeProcessResponse {
  success: boolean
  message: string
  error?: string
  logs?: string[]
  merged_sheet_count?: number
  appended_row_count?: number
  new_sheet_count?: number
  duplicate_po_count?: number
  error_count?: number
  output_file?: string
  request_id?: string
  history_id?: string
  result_file_id?: number | null
  result_download_path?: string
  result_download_backend_target?: 'default' | 'local' | 'remote'
  result_file?: ProcessHistoryResultFile | null
  history_warnings?: string[]
}

export async function processJaneFinishedGoodsMergeFiles(
  request: JaneFinishedGoodsMergeProcessRequest,
  onProgress: (percentage: number) => void,
): Promise<JaneFinishedGoodsMergeProcessResponse> {
  const formData = new FormData()

  formData.append('original_file', request.originalFile)
  formData.append('new_order_file', request.newOrderFile)

  const orderDate = request.orderDate.trim()
  if (orderDate) {
    formData.append('order_date', orderDate)
  }

  return postFormData<JaneFinishedGoodsMergeProcessResponse>({
    path: '/api/jane-finished-goods-merge/process',
    formData,
    onProgress,
  })
}
