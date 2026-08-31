import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

const pageSource = readFileSync(
  fileURLToPath(new URL('./JasonPdfReorderPage.vue', import.meta.url)),
  'utf8',
)
const fastBarSource = readFileSync(
  fileURLToPath(new URL('./components/FastReorderBar.vue', import.meta.url)),
  'utf8',
)
const generationPanelSource = readFileSync(
  fileURLToPath(new URL('./components/GenerationLogPanel.vue', import.meta.url)),
  'utf8',
)
const apiSource = readFileSync(
  fileURLToPath(new URL('./jasonPdfReorderApi.ts', import.meta.url)),
  'utf8',
)

describe('JasonPdfReorderPage source', () => {
  it('is implemented as a Vue page instead of executing raw recovered HTML', () => {
    expect(pageSource).not.toContain('original-index.html?raw')
    expect(pageSource).not.toContain('new Function')
    expect(pageSource).not.toContain('attachShadow')
    expect(pageSource).not.toContain('innerHTML')
  })

  it('downloads generated PDFs only through the shared authenticated backend transport', () => {
    expect(apiSource).toContain('requestBackendFileDownload(path, { fallbackFilename })')
    expect(pageSource).toContain('await downloadJasonPdfReorderResult(')
    expect(pageSource).not.toContain('window.open(download')
    expect(fastBarSource).not.toContain(':href="download')
    expect(generationPanelSource).not.toContain(':href="download')
  })
})
