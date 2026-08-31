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

  it('retries only failed workbook rows without downloading successful Invoice PDFs again', () => {
    expect(source).toContain("text('只重试失败项')")
    expect(source).toContain('retryOnly: true')
    expect(source).toContain('retryItems: retryRows.map')
    expect(source).toContain('rowIndex: item.rowIndex')
    expect(source).toContain('invoiceNumber: item.invoiceNumber')
    expect(source).toContain('reuseDownloadDirectory: Boolean(lastRunDownloadDirectory.value)')
    expect(source).toContain('executorHealth.value?.capabilities?.poAutoDownloadRetryFailed')
    expect(source).toContain("!item.ok && !item.skipped")
  })

  it('keeps a restored failed-only retry context when the source Excel is selected again', () => {
    expect(source).toContain('const preserveRetryContext = failureDetails.value.length > 0')
    expect(source).toContain("text('Excel 已选择，可继续只重试上次失败项。')")
    expect(source).toContain('applyCompletedPoDownloadRunFromHealth(executorHealth.value, false)')
  })

  it('does not overwrite a received business result when run-record archiving fails', () => {
    expect(source).toContain("'po-auto-download-run-record-finish-failure'")
    expect(source).toContain('if (!attemptResultReceived)')
  })

  it('persists the derived partial status instead of reducing completion to success or failed', () => {
    expect(source).toContain('resolvePoAutoDownloadRunStatus({ executorOk: ok, downloaded, failed })')
    expect(source).toMatch(/record\.runId,\r?\n\s+status,/)
    expect(source).not.toContain("ok ? 'success' : 'failed'")
  })

  it('downloads the shared template through authenticated backend transports', () => {
    const downloadStart = source.indexOf('async function downloadTemplate()')
    const downloadEnd = source.indexOf('function openFilePicker()', downloadStart)
    const downloadSource = source.slice(downloadStart, downloadEnd)

    expect(downloadSource).toContain('requestBackendJson<ExecutorResponsePayload>')
    expect(downloadSource).toContain('requestBackendFileDownload(TEMPLATE_DOWNLOAD_PATH')
    expect(downloadSource).not.toContain('fetch(')
    expect(downloadSource).not.toContain('URL.createObjectURL')
    expect(downloadSource).not.toContain("document.createElement('a')")
  })
})
