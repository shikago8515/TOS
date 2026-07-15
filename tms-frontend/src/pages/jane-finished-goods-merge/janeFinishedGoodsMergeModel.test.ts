import { describe, expect, it } from 'vitest'

import {
  buildJaneFinishedGoodsMergeSummary,
  janeFinishedGoodsMergeModuleId,
  janeFinishedGoodsMergeModuleName,
} from './janeFinishedGoodsMergeModel'

describe('janeFinishedGoodsMergeModel', () => {
  it('uses a stable module id and Chinese module name', () => {
    expect(janeFinishedGoodsMergeModuleId).toBe('excel-jane-finished-goods-merge')
    expect(janeFinishedGoodsMergeModuleName).toBe('成品表合并')
  })

  it('builds result summary from backend merge stats', () => {
    const summary = buildJaneFinishedGoodsMergeSummary(
      {
        success: true,
        message: 'ok',
        merged_sheet_count: 1,
        appended_row_count: 2,
        new_sheet_count: 1,
        duplicate_po_count: 1,
        error_count: 1,
        output_file: 'merged.xlsx',
      },
      {
        originalFileCount: 1,
        newOrderFileCount: 1,
        orderDate: '2026-06-29',
      },
    )

    expect(summary).toEqual([
      { label: '原成品表', value: '1' },
      { label: '新下单部分表', value: '1', note: '下单日期：2026-06-29' },
      { label: '更新 Sheet', value: '1' },
      { label: '追加明细行', value: '2' },
      { label: '新增 Sheet', value: '1' },
      { label: '重复 PO', value: '1', note: '已生成错误信息 sheet 并高亮重复行' },
      { label: '结果文件', value: '已生成' },
    ])
  })
})
