import { describe, expect, it } from 'vitest'

import { buildShippingPdfReconciliationCompletionMessage } from './shippingPdfReconciliationSummary'
import type { ShippingPdfReconciliationOutcome } from './shippingPdfReconciliationTypes'

function outcome(overrides: Partial<ShippingPdfReconciliationOutcome> = {}): ShippingPdfReconciliationOutcome {
  return {
    success: true,
    message: 'ok',
    request_id: 'request-1',
    source_module_id: 'shipping-automation',
    trigger_mode: 'automatic',
    output_file: 'VENT-最终结果.xlsx',
    download_path: '/download/result.xlsx',
    downloadUrl: 'http://127.0.0.1/result.xlsx',
    summary: {
      excel_invoice_count: 3,
      pdf_file_count: 3,
      matched_count: 3,
      passed_count: 3,
      failed_count: 0,
      shipment_missing_count: 0,
      missing_pdf_count: 0,
      unmatched_pdf_count: 0,
    },
    rows: [],
    ...overrides,
  }
}

describe('buildShippingPdfReconciliationCompletionMessage', () => {
  it('explains that the whole chain was automatic and lists the final sheets', () => {
    const message = buildShippingPdfReconciliationCompletionMessage(outcome())
    expect(message).toContain('无需再次上传文件')
    expect(message).toContain('通过 3，异常 0')
    expect(message).toContain('“自动化结果”“Cartons核对结果”“PDF结果校对”')
  })

  it('lists abnormal invoices and key failure counts', () => {
    const message = buildShippingPdfReconciliationCompletionMessage(outcome({
      summary: {
        excel_invoice_count: 3,
        pdf_file_count: 3,
        matched_count: 2,
        passed_count: 1,
        failed_count: 2,
        shipment_missing_count: 1,
        missing_pdf_count: 1,
        unmatched_pdf_count: 0,
      },
      rows: [
        { invoice_number: 'INV-1001', overall_passed: false } as ShippingPdfReconciliationOutcome['rows'][number],
        { invoice_number: 'INV-1002', overall_passed: false } as ShippingPdfReconciliationOutcome['rows'][number],
      ],
    }))
    expect(message).toContain('异常 Invoice：INV-1001、INV-1002')
    expect(message).toContain('Shipment Number 缺失 1')
    expect(message).toContain('Excel Invoice 缺少 PDF 1')
  })
})
