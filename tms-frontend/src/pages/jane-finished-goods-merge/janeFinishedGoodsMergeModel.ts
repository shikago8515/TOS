import { readProcessOutputFilename, type ProcessSummaryItem } from '../../shared/process/processHistory'
import type { JaneFinishedGoodsMergeProcessResponse } from './janeFinishedGoodsMergeApi'

export const janeFinishedGoodsMergeModuleId = 'excel-jane-finished-goods-merge'
export const janeFinishedGoodsMergeModuleName = '成品表合并'

export interface JaneFinishedGoodsMergeInputState {
  originalFileCount: number
  newOrderFileCount: number
  orderDate: string
}

export function buildJaneFinishedGoodsMergeSummary(
  response: JaneFinishedGoodsMergeProcessResponse,
  input: JaneFinishedGoodsMergeInputState,
): ProcessSummaryItem[] {
  const normalizedOrderDate = input.orderDate.trim()
  const duplicatePoCount = response.duplicate_po_count ?? 0

  return [
    {
      label: '原成品表',
      value: String(input.originalFileCount),
    },
    {
      label: '新下单部分表',
      value: String(input.newOrderFileCount),
      note: normalizedOrderDate
        ? `下单日期：${normalizedOrderDate}`
        : '未填写时使用系统当天日期',
    },
    {
      label: '更新 Sheet',
      value: String(response.merged_sheet_count ?? '-'),
    },
    {
      label: '追加明细行',
      value: String(response.appended_row_count ?? '-'),
    },
    {
      label: '新增 Sheet',
      value: String(response.new_sheet_count ?? '-'),
    },
    {
      label: '重复 PO',
      value: String(duplicatePoCount),
      note: duplicatePoCount > 0
        ? '已生成错误信息 sheet 并高亮重复行'
        : undefined,
    },
    {
      label: '结果文件',
      value: readProcessOutputFilename(response)
        ? '已生成'
        : response.success
          ? '可下载'
          : '未生成',
    },
  ]
}
