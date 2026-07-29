import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

function readPageSource(): string {
  return readFileSync(new URL('./JanePage.vue', import.meta.url), 'utf8')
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

describe('JanePage history archive warning source', () => {
  it('passes backend history warnings into the shared result summary', () => {
    const source = readPageSource()

    expect(source).toContain(':warnings="historyWarnings"')
    expect(source).toContain('const historyWarnings = ref<string[]>([])')
    expect(source).toContain('historyWarnings.value = historyMetadata.historyWarnings ?? []')
  })
})

describe('JanePage upload fields source', () => {
  it('allows xlsm workbooks for Release/Unrelease while keeping country.xlsx locked to xlsx', () => {
    const uploadFieldsBlock = extractUploadFieldsBlock(readPageSource())
    const customerFieldBlock = extractUploadFieldBlock(uploadFieldsBlock, 'customer')
    const countryFieldBlock = extractUploadFieldBlock(uploadFieldsBlock, 'country')

    expect(customerFieldBlock).toContain("accept: '.xls,.xlsx,.xlsm'")
    expect(customerFieldBlock).toContain("acceptLabel: '支持 .xls / .xlsx / .xlsm'")
    expect(countryFieldBlock).toContain("accept: '.xlsx'")
    expect(countryFieldBlock).toContain("acceptLabel: '支持 .xlsx'")
    expect(countryFieldBlock).not.toContain('.xlsm')
  })
})
