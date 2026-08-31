import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

function readPageSource(): string {
  return readFileSync(new URL('./ProcessHistoryResultsPage.vue', import.meta.url), 'utf8')
}

describe('ProcessHistoryResultsPage source', () => {
  it('keeps server pagination authoritative and separates local pending and fallback records', () => {
    const source = readPageSource()

    expect(source).toContain('downloadableOnly: true')
    expect(source).toContain("backendTarget: 'remote'")
    expect(source).toContain('filterDownloadableProcessRecords(payload.records)')
    expect(source).toContain('filterLocalDownloadableProcessRecords')
    expect(source).toContain('filterLocalPendingProcessRecords')
    expect(source).toContain('records.value = downloadableRecords')
    expect(source).not.toContain('mergeDownloadableProcessRecords(downloadableRecords')
    expect(source).toContain('personId: selectedHistoryModuleIds.value.length > 0 ? undefined : personId.value')
    expect(source).toContain('selectedHistoryModuleIds.value.length > 0 ? selectedHistoryModuleIds.value : undefined')
    expect(source).toContain('module.historyModuleIds')
  })

  it('keeps row download buttons enabled for listed downloadable records', () => {
    const source = readPageSource()

    expect(source).toContain(':disabled="downloadingRecordId === record.id"')
    expect(source).not.toContain(':disabled="!record.resultDownloadPath || downloadingRecordId === record.id"')
  })

  it('keeps the empty state visible when remote loading falls back to empty local history', () => {
    const source = readPageSource()

    expect(source).toContain('!records.length && (!loadErrorMessage || usingLocalFallback)')
  })

  it('keeps download errors visible during local fallback mode', () => {
    const source = readPageSource()

    expect(source).toContain('v-if="downloadErrorMessage"')
    expect(source).toContain("downloadErrorMessage.value = readErrorMessage(error, '历史结果文件下载失败')")
    expect(source).not.toContain('downloadErrorMessage && !usingLocalFallback')
  })

  it('ignores stale remote responses after the person or module changes', () => {
    const source = readPageSource()

    expect(source).toContain('let recordsRequestSequence = 0')
    expect(source).toContain('const requestSequence = ++recordsRequestSequence')
    expect(source).toContain('if (requestSequence !== recordsRequestSequence) return')
    expect(source).toContain('if (requestSequence === recordsRequestSequence)')
  })

  it('refreshes active local archive jobs and stops polling when the page is left', () => {
    const source = readPageSource()

    expect(source).toMatch(
      /new Set\(\[\s*'queued',\s*'processing',\s*'retry_wait',\s*'waiting_config',\s*\]\)/,
    )
    expect(source).toContain('schedulePendingRefresh()')
    expect(source).toContain('PENDING_REFRESH_INTERVAL_MS')
    expect(source).toContain('MAX_PENDING_AUTO_REFRESHES')
    expect(source).toContain('pendingAutoRefreshCount += 1')
    expect(source).toContain('onBeforeUnmount(() =>')
    expect(source).toContain('clearPendingRefresh()')
    expect(source).toContain('usingLocalFallback.value')
  })

  it('confirms pending request ids independently from the current server page', () => {
    const source = readPageSource()

    expect(source).toContain('confirmPendingRecordsOutsideCurrentPage')
    expect(source).toContain("fetchPersistedProcessHistoryRecord(record.id, 'remote')")
    expect(source).toContain("archiveStatus: 'completed'")
    expect(source).toContain('completedRecordIds.has(record.id)')
  })

  it('does not hide an existing download error during a background archive refresh', () => {
    const source = readPageSource()

    expect(source).toContain('async function loadRecords(isAutoRefresh = false)')
    expect(source).toContain("if (!isAutoRefresh) downloadErrorMessage.value = ''")
    expect(source).toContain('void loadRecords(true)')
  })

  it('builds the history page title by language instead of spacing-sensitive concatenation', () => {
    const source = readPageSource()

    expect(source).toContain('{{ historyPageTitle }}')
    expect(source).toContain('const historyPageTitle = computed')
    expect(source).toContain('`${personLabel.value} History Results`')
    expect(source).toContain('`${personLabel.value} ${text(\'历史结果\')}`')
    expect(source).not.toContain("{{ personLabel }}{{ text(' 历史结果') }}")
  })
})
