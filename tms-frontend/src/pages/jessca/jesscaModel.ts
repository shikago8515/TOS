import { readProcessOutputFilename, type ProcessSummaryItem } from '../../shared/process/processHistory'
import type { JesscaProcessResponse } from './jesscaApi'

export const jesscaModuleId = 'excel-jessca'
export const jesscaModuleName = 'Invoice 核对'

export function buildJesscaSummary(
  response: JesscaProcessResponse,
  invoiceFileCount: number,
  supportingPdfFileCount = 0,
): ProcessSummaryItem[] {
  const matchedCount = response.matches
    ? Object.values(response.matches).reduce((sum, value) => sum + Number(value || 0), 0)
    : undefined
  const diagnosticIssueCount = response.diagnostics
    ? Object.entries(response.diagnostics).reduce(
        (sum, [status, value]) => sum + (status === '一致' ? 0 : Number(value || 0)),
        0,
      )
    : undefined

  const items: ProcessSummaryItem[] = [
    {
      label: '发票文件',
      value: String(response.invoice_count ?? invoiceFileCount),
    },
    {
      label: '商品总数',
      value: String(response.total_items ?? '-'),
    },
    {
      label: '匹配数量',
      value: matchedCount === undefined ? '-' : String(matchedCount),
    },
    {
      label: '异常诊断',
      value: diagnosticIssueCount === undefined ? '-' : String(diagnosticIssueCount),
    },
    {
      label: '结果文件',
      value:
        readProcessOutputFilename(response)
          ? '已生成'
          : response.success
            ? '可下载'
            : '未生成',
    },
  ]

  const supportingPdfItems: ProcessSummaryItem[] = []
  if (supportingPdfFileCount > 0) {
    supportingPdfItems.push({
      label: '辅助 PDF',
      value: String(supportingPdfFileCount),
    })
  }
  if (Number(response.tc_count ?? 0) > 0 || Number(response.tc_summary_count ?? 0) > 0) {
    supportingPdfItems.push(
      {
        label: 'TC核对记录',
        value: String(response.tc_count ?? '-'),
      },
      {
        label: 'TC异常',
        value: String(response.tc_total_issue_count ?? response.tc_issue_count ?? '-'),
      },
    )
  }
  if (Number(response.packing_count ?? 0) > 0) {
    supportingPdfItems.push(
      {
        label: 'Packing核对记录',
        value: String(response.packing_count ?? '-'),
      },
      {
        label: 'Packing异常',
        value: String(response.packing_issue_count ?? '-'),
      },
    )
  }
  if (supportingPdfItems.length > 0) {
    items.splice(4, 0, ...supportingPdfItems)
  }

  if (response.amount_words_count !== undefined) {
    items.splice(
      4,
      0,
      {
        label: '大写金额核对',
        value: String(response.amount_words_count ?? '-'),
      },
      {
        label: '大写金额异常',
        value: String(response.amount_words_issue_count ?? '-'),
      },
    )
  }

  return items
}
