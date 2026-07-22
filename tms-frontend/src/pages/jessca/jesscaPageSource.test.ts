import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

function readPageSource(): string {
  return readFileSync(new URL('./JesscaPage.vue', import.meta.url), 'utf8')
}

function extractUploadFieldsBlock(source: string): string {
  const match = source.match(/const uploadFields = computed<ExcelFileField\[\]>\(\(\) => \[[\s\S]*?\]\)/u)
  return match?.[0] ?? ''
}

function extractUploadFieldBlock(uploadFieldsBlock: string, fieldId: string): string {
  const marker = `id: '${fieldId}'`
  const startIndex = uploadFieldsBlock.indexOf(marker)
  if (startIndex < 0) {
    return ''
  }

  const nextFieldIndex = uploadFieldsBlock.indexOf('\n  {', startIndex + marker.length)
  return uploadFieldsBlock.slice(
    startIndex,
    nextFieldIndex >= 0 ? nextFieldIndex : uploadFieldsBlock.length,
  )
}

describe('JesscaPage source', () => {
  it('uses the invoice compare title without the Jessica prefix', () => {
    const pageSource = readPageSource()

    expect(pageSource).toContain('title="Invoice 核对"')
    expect(pageSource).not.toContain('title="jessica')
    expect(pageSource).not.toContain('title="Jessica')
  })

  it('does not render helper copy under upload field labels', () => {
    const uploadFieldsBlock = extractUploadFieldsBlock(readPageSource())

    expect(uploadFieldsBlock).toContain("id: 'invoice'")
    expect(uploadFieldsBlock).toContain("id: 'reference'")
    expect(uploadFieldsBlock).toContain("id: 'tc-invoice'")
    expect(uploadFieldsBlock).toContain("label: 'TC INV PDF（可多选）'")
    expect(uploadFieldsBlock).not.toContain('Packing List PDF')
    expect(uploadFieldsBlock).not.toContain('hint:')
  })

  it('allows xlsm workbooks for invoice and reference uploads while keeping TC INV as PDF', () => {
    const uploadFieldsBlock = extractUploadFieldsBlock(readPageSource())

    const invoiceFieldBlock = extractUploadFieldBlock(uploadFieldsBlock, 'invoice')
    const referenceFieldBlock = extractUploadFieldBlock(uploadFieldsBlock, 'reference')
    const tcInvoiceFieldBlock = extractUploadFieldBlock(uploadFieldsBlock, 'tc-invoice')

    expect(invoiceFieldBlock).toContain("accept: '.xls,.xlsx,.xlsm'")
    expect(invoiceFieldBlock).toContain("acceptLabel: '支持 .xls / .xlsx / .xlsm'")
    expect(referenceFieldBlock).toContain("accept: '.xls,.xlsx,.xlsm'")
    expect(referenceFieldBlock).toContain("acceptLabel: '支持 .xls / .xlsx / .xlsm'")
    expect(tcInvoiceFieldBlock).toContain("accept: '.pdf'")
    expect(tcInvoiceFieldBlock).toContain("acceptLabel: '支持 .pdf'")
  })
})
