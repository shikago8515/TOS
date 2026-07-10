import { describe, expect, it } from 'vitest'

import {
  buildJesscaTcInvTemplateSummary,
  jesscaTcInvTemplateModuleId,
  jesscaTcInvTemplateModuleName,
} from './jesscaTcInvTemplateModel'

describe('jesscaTcInvTemplateModel', () => {
  it('uses a dedicated module id and display name for process history', () => {
    expect(jesscaTcInvTemplateModuleId).toBe('jessca-tc-inv-template')
    expect(jesscaTcInvTemplateModuleName).toBe('TC INV 生成 TMS Invoice')
  })

  it('summarizes generated invoice fields from the backend response', () => {
    const summary = buildJesscaTcInvTemplateSummary({
      success: true,
      message: 'ok',
      output_file: 'result.xlsx',
      invoice_number: 'FS2602006',
      invoice_date: '2026-02-02',
      delivery_date: '2026-02-02',
      line_count: 6,
      total_quantity: 18,
      invoice_total: 4442.39,
      warnings: [],
    })

    expect(summary).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ label: 'Invoice No.', value: 'FS2602006' }),
        expect.objectContaining({ label: 'Invoice Date', value: '2026-02-02' }),
        expect.objectContaining({ label: 'Delivery Date', value: '2026-02-02' }),
        expect.objectContaining({ label: '明细行数', value: '6' }),
        expect.objectContaining({ label: '总数量', value: '18' }),
        expect.objectContaining({ label: 'Invoice Total', value: '4,442.39' }),
        expect.objectContaining({ label: '结果文件', value: '已生成' }),
      ]),
    )
  })
})
