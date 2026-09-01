import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

function readPageSource(): string {
  return readFileSync(new URL('./JesscaTcInvTemplatePage.vue', import.meta.url), 'utf8')
}

function extractUploadFieldsBlock(source: string): string {
  const match = source.match(/const uploadFields = computed<ExcelFileField\[\]>\(\(\) => \[[\s\S]*?\]\)/u)
  return match?.[0] ?? ''
}

describe('JesscaTcInvTemplatePage source', () => {
  it('renders the dedicated template fill title and one required multi-select PDF upload field', () => {
    const pageSource = readPageSource()
    const uploadFieldsBlock = extractUploadFieldsBlock(pageSource)

    expect(pageSource).toContain('title="TC INV 生成 TMS Invoice"')
    expect(uploadFieldsBlock).toContain("id: 'tc-invoice'")
    expect(uploadFieldsBlock).toContain("label: 'TC INV PDF（可多选）'")
    expect(uploadFieldsBlock).toContain('multiple: true')
    expect(uploadFieldsBlock).toContain("accept: '.pdf'")
    expect(uploadFieldsBlock).not.toContain("id: 'invoice'")
    expect(uploadFieldsBlock).not.toContain("id: 'reference'")
  })

  it('uses the feature API module rather than direct fetch', () => {
    const pageSource = readPageSource()

    expect(pageSource).toContain('processJesscaTcInvTemplate')
    expect(pageSource).not.toContain('fetch(')
  })
})
