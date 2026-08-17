import type { ShippingPdfReconciliationOutcome } from './shippingPdfReconciliationTypes'

const FINAL_WORKBOOK_SHEETS = '“自动化结果”“Cartons核对结果”“PDF结果校对”'

export function buildShippingPdfReconciliationCompletionMessage(
  outcome: ShippingPdfReconciliationOutcome,
): string {
  const { summary } = outcome
  const lines = [
    '浏览器自动化已完成，下载的 PDF 已自动核对，无需再次上传文件。',
    `PDF 核对：通过 ${summary.passed_count}，异常 ${summary.failed_count}，匹配 ${summary.matched_count}/${summary.excel_invoice_count} 个 Invoice。`,
  ]

  if (summary.failed_count > 0) {
    const abnormalInvoices = outcome.rows
      .filter(row => !row.overall_passed)
      .map(row => row.invoice_number || '未识别 Invoice')
      .filter((value, index, values) => values.indexOf(value) === index)
    if (abnormalInvoices.length > 0) {
      const visibleInvoices = abnormalInvoices.slice(0, 5)
      const remainingCount = abnormalInvoices.length - visibleInvoices.length
      lines.push(`异常 Invoice：${visibleInvoices.join('、')}${remainingCount > 0 ? ` 等 ${abnormalInvoices.length} 个` : ''}。`)
    }

    const details: string[] = []
    if (summary.shipment_missing_count > 0) details.push(`Shipment Number 缺失 ${summary.shipment_missing_count}`)
    if (summary.missing_pdf_count > 0) details.push(`Excel Invoice 缺少 PDF ${summary.missing_pdf_count}`)
    if (summary.unmatched_pdf_count > 0) details.push(`PDF 未匹配 Excel ${summary.unmatched_pdf_count}`)
    if (details.length > 0) lines.push(`重点异常：${details.join('；')}。`)
  }

  lines.push(`最终 Excel 已生成，包含 ${FINAL_WORKBOOK_SHEETS}。`)
  return lines.join('\n')
}
