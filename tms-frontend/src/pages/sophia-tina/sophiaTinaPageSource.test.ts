import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

function readPageSource(): string {
  return readFileSync(new URL('./SophiaTinaPage.vue', import.meta.url), 'utf8')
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

describe('SophiaTinaPage source', () => {
  it('allows xlsm workbooks for all Excel upload fields', () => {
    const uploadFieldsBlock = extractUploadFieldsBlock(readPageSource())
    const excelFieldIds = ['tms', 'tms-price', 'price', 'allocation', 'shipment-method']

    excelFieldIds.forEach((fieldId) => {
      const fieldBlock = extractUploadFieldBlock(uploadFieldsBlock, fieldId)

      expect(fieldBlock).toContain("accept: '.xls,.xlsx,.xlsm'")
      expect(fieldBlock).toContain("acceptLabel: '支持 .xls / .xlsx / .xlsm'")
    })
  })
})
