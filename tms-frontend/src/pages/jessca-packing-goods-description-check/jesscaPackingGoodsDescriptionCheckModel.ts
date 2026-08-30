import { readProcessOutputFilename, type ProcessSummaryItem } from '../../shared/process/processHistory'
import type { JesscaPackingGoodsDescriptionCheckResponse } from './jesscaPackingGoodsDescriptionCheckApi'

export const jesscaPackingGoodsDescriptionCheckModuleId =
  'jessca-packing-goods-description-check'
export const jesscaPackingGoodsDescriptionCheckModuleName =
  'Packing List Goods Description 检测'

function formatInteger(value: number | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return '-'
  }

  return String(value)
}

export function buildJesscaPackingGoodsDescriptionCheckSummary(
  response: JesscaPackingGoodsDescriptionCheckResponse,
): ProcessSummaryItem[] {
  return [
    {
      label: 'PDF 文件',
      value: formatInteger(response.file_count),
    },
    {
      label: '检测记录',
      value: formatInteger(response.record_count),
    },
    {
      label: '正常',
      value: formatInteger(response.ok_count),
    },
    {
      label: 'Goods Description 为空',
      value: formatInteger(response.missing_count),
    },
    {
      label: '未识别',
      value: formatInteger(response.unrecognized_count),
    },
    {
      label: '异常合计',
      value: formatInteger(response.issue_count),
    },
    {
      label: '结果文件',
      value: readProcessOutputFilename(response) ? '已生成' : response.success ? '可下载' : '未生成',
    },
  ]
}
