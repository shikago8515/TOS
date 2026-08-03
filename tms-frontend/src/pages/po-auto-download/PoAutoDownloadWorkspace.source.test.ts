import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const source = readFileSync(new URL('./components/PoAutoDownloadWorkspace.vue', import.meta.url), 'utf8')

describe('PoAutoDownloadWorkspace source', () => {
  it('adds executor Invoice PDFs to the existing run completion file list', () => {
    expect(source).toContain('urls.invoicePdfFiles')
    expect(source).toContain("'invoice_pdf'")
    expect(source).toContain("'application/pdf'")
    expect(source).toContain('return [...summaryFiles, ...invoicePdfFiles]')
  })
})
