import { readProcessOutputFilename, type ProcessSummaryItem } from '../../shared/process/processHistory'
import type { JesscaTcInvTemplateResponse } from './jesscaTcInvTemplateApi'

export const jesscaTcInvTemplateModuleId = 'jessca-tc-inv-template'
export const jesscaTcInvTemplateModuleName = 'TC INV 生成 TMS Invoice'

function formatOptionalText(value: string | undefined): string {
  return value?.trim() || '-'
}

function formatInteger(value: number | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return '-'
  }

  return String(value)
}

function formatAmount(value: number | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return '-'
  }

  return new Intl.NumberFormat('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(value)
}

export function buildJesscaTcInvTemplateSummary(
  response: JesscaTcInvTemplateResponse,
): ProcessSummaryItem[] {
  return [
    {
      label: 'Invoice No.',
      value: formatOptionalText(response.invoice_number),
    },
    {
      label: 'Invoice Date',
      value: formatOptionalText(response.invoice_date),
    },
    {
      label: 'Delivery Date',
      value: formatOptionalText(response.delivery_date),
    },
    {
      label: '明细行数',
      value: formatInteger(response.line_count),
    },
    {
      label: '总数量',
      value: formatInteger(response.total_quantity),
    },
    {
      label: 'Invoice Total',
      value: formatAmount(response.invoice_total),
    },
    {
      label: '结果文件',
      value: readProcessOutputFilename(response) ? '已生成' : response.success ? '可下载' : '未生成',
    },
  ]
}
