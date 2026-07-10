import { describe, expect, it } from 'vitest'

import {
  buildJesscaPackingGoodsDescriptionCheckSummary,
  jesscaPackingGoodsDescriptionCheckModuleId,
  jesscaPackingGoodsDescriptionCheckModuleName,
} from './jesscaPackingGoodsDescriptionCheckModel'

describe('jesscaPackingGoodsDescriptionCheckModel', () => {
  it('defines stable module metadata', () => {
    expect(jesscaPackingGoodsDescriptionCheckModuleId).toBe(
      'jessca-packing-goods-description-check',
    )
    expect(jesscaPackingGoodsDescriptionCheckModuleName).toBe(
      'Packing List Goods Description 检测',
    )
  })

  it('builds result summary from response counters', () => {
    const summary = buildJesscaPackingGoodsDescriptionCheckSummary({
      success: true,
      message: 'ok',
      output_file: 'result.xlsx',
      file_count: 2,
      record_count: 25,
      ok_count: 24,
      missing_count: 1,
      unrecognized_count: 0,
      issue_count: 1,
    })

    expect(summary).toEqual([
      { label: 'PDF 文件', value: '2' },
      { label: '检测记录', value: '25' },
      { label: '正常', value: '24' },
      { label: 'Goods Description 为空', value: '1' },
      { label: '未识别', value: '0' },
      { label: '异常合计', value: '1' },
      { label: '结果文件', value: '已生成' },
    ])
  })
})
