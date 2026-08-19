import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

function readPageSource(): string {
  return readFileSync(new URL('./IplexDualTableComparePage.vue', import.meta.url), 'utf8')
}

function extractUploadFieldsBlock(source: string): string {
  const match = source.match(/const uploadFields = computed<ExcelFileField\[\]>\(\(\) => \[[\s\S]*?\]\)/u)
  return match?.[0] ?? ''
}

describe('IplexDualTableComparePage source', () => {
  it('does not render helper copy under upload field labels', () => {
    const uploadFieldsBlock = extractUploadFieldsBlock(readPageSource())

    expect(uploadFieldsBlock).toContain("id: 'main'")
    expect(uploadFieldsBlock).toContain("id: 'lookup'")
    expect(uploadFieldsBlock).not.toContain('hint:')
  })

  it('labels the second upload field as the target workbook', () => {
    const uploadFieldsBlock = extractUploadFieldsBlock(readPageSource())

    expect(uploadFieldsBlock).toContain("label: 'Total Adjustment & Shas Vas Price 汇总表'")
    expect(uploadFieldsBlock).toContain("label: 'Total Adjustment & Shas Vas Price 目标表'")
  })

  it('uses business workbook names in mismatch preview headings', () => {
    const pageSource = readPageSource()

    expect(pageSource).toContain("text('目标表行号')")
    expect(pageSource).toContain('<th>PO Number</th>')
    expect(pageSource).not.toContain('<th>BUYER ORDER NO.</th>')
    expect(pageSource).toContain("text('目标表单价')")
    expect(pageSource).toContain("text('汇总表单价')")
    expect(pageSource).toContain("text('目标表金额')")
    expect(pageSource).toContain("text('汇总表金额')")
    expect(pageSource).not.toContain("text('RC 行号')")
    expect(pageSource).not.toContain("text('RC 单价')")
    expect(pageSource).not.toContain("text('PO 单价')")
    expect(pageSource).not.toContain("text('RC 金额')")
    expect(pageSource).not.toContain("text('PO 金额')")
  })

  it('does not render helper copy under the mismatch preview title', () => {
    const pageSource = readPageSource()

    expect(pageSource).toContain('核对异常列表')
    expect(pageSource).not.toContain('只显示差值不为 0 或未匹配的 RC 行。')
  })

  it('describes canonical summary headers and legacy aliases', () => {
    const pageSource = readPageSource()

    expect(pageSource).toContain('PO Number（兼容 PO #）')
    expect(pageSource).not.toContain('汇总表的 PO #、Adjustment_per_unit')
    expect(pageSource).toContain('Shas Vas Price Per Unit（兼容 Adjustment_per_unit）')
    expect(pageSource).not.toContain('、Adjustment_per_unit、')
    expect(pageSource).toContain('Total Adjustments（兼容 Total Adjustment Amount）')
    expect(pageSource).not.toContain('、Total Adjustment Amount，以及')
  })
})
