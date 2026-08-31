import { beforeEach, describe, expect, it, vi } from 'vitest'

import {
  buildBackendDownloadUrl,
  postFormData,
  requestBackendFileDownload,
} from '../../shared/api/backendClient'
import {
  downloadShippingPdfReconciliationResult,
  processShippingPdfReconciliation,
} from './shippingPdfReconciliationApi'
import type { ShippingPdfReconciliationOutcome } from './shippingPdfReconciliationTypes'

vi.mock('../../shared/api/backendClient', () => ({
  buildBackendDownloadUrl: vi.fn(),
  postFormData: vi.fn(),
  requestBackendFileDownload: vi.fn(),
}))

const summary = {
  excel_invoice_count: 1,
  pdf_file_count: 1,
  matched_count: 1,
  passed_count: 1,
  failed_count: 0,
  shipment_missing_count: 0,
  missing_pdf_count: 0,
  unmatched_pdf_count: 0,
}

describe('shippingPdfReconciliationApi', () => {
  beforeEach(() => {
    vi.mocked(buildBackendDownloadUrl).mockReset()
    vi.mocked(postFormData).mockReset()
    vi.mocked(requestBackendFileDownload).mockReset()
  })

  it('keeps the response download target and explicit backend base URL', async () => {
    vi.mocked(postFormData).mockResolvedValue({
      success: true,
      message: 'ok',
      request_id: 'request-1',
      source_module_id: 'shipping-automation',
      trigger_mode: 'manual',
      output_file: 'result.xlsx',
      download_path: '/api/shipping-pdf-reconciliation/download/local.xlsx',
      result_download_path: '/api/process-history/files/file-1/download',
      result_download_backend_target: 'remote',
      summary,
      rows: [],
    })
    vi.mocked(buildBackendDownloadUrl).mockResolvedValue(
      'https://tos.example.test/tos/desktop-api/api/process-history/files/file-1/download',
    )
    const excelFile = new File(['excel'], 'source.xlsx')
    const pdfFile = new File(['pdf'], 'packing.pdf', { type: 'application/pdf' })

    const outcome = await processShippingPdfReconciliation({
      excelFile,
      pdfFiles: [pdfFile],
      sourceModuleId: 'shipping-automation',
      triggerMode: 'manual',
      backendBaseUrl: 'https://tos.example.test/tos/desktop-api',
    })

    expect(postFormData).toHaveBeenCalledWith(expect.objectContaining({
      path: '/api/shipping-pdf-reconciliation/process',
      baseUrl: 'https://tos.example.test/tos/desktop-api',
    }))
    expect(buildBackendDownloadUrl).toHaveBeenCalledWith(
      '/api/process-history/files/file-1/download',
      'remote',
      'https://tos.example.test/tos/desktop-api',
    )
    expect(outcome.downloadUrl).toContain('/api/process-history/files/file-1/download')
  })

  it('downloads through the shared authenticated backend file transport', async () => {
    const outcome = {
      output_file: 'result.xlsx',
      download_path: '/api/shipping-pdf-reconciliation/download/local.xlsx',
      result_download_path: '/api/process-history/files/file-1/download',
      result_download_backend_target: 'remote',
    } as ShippingPdfReconciliationOutcome

    await downloadShippingPdfReconciliationResult(
      outcome,
      'https://tos.example.test/tos/desktop-api',
    )

    expect(requestBackendFileDownload).toHaveBeenCalledWith(
      '/api/process-history/files/file-1/download',
      {
        backendTarget: 'remote',
        baseUrl: 'https://tos.example.test/tos/desktop-api',
        fallbackFilename: 'result.xlsx',
      },
    )
  })
})
