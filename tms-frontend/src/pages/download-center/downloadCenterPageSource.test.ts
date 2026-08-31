import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const source = readFileSync(new URL('./DownloadCenterPage.vue', import.meta.url), 'utf8')
const apiSource = readFileSync(new URL('./downloadCenterApi.ts', import.meta.url), 'utf8')

describe('DownloadCenterPage source', () => {
  it('contains both unified views and no demo data', () => {
    expect(source).toContain("activeView === 'activities'")
    expect(source).toContain("activeView === 'files'")
    expect(source).toContain('全部执行记录')
    expect(source).toContain('可下载文件')
    expect(source).not.toContain('demoRows')
    expect(source).not.toContain('前端演示数据')
  })

  it('loads real records and files from the dedicated download center API', () => {
    expect(source).toContain('fetchDownloadCenterActivities')
    expect(source).toContain('fetchDownloadCenterFiles')
    expect(source).toContain('fetchDownloadCenterActivityDetail')
    expect(source).toContain('downloadDownloadCenterFile')
  })

  it('renders page data without waiting for summaries and ignores stale requests', () => {
    expect(source).toContain('currentPageRequestSequence')
    expect(source).toContain('summaryRequestSequence')
    expect(source).toContain('summaryPromise = loadSummaryData(summaryQuery, requestedView)')
    expect(source).toContain('const payload = await fetchDownloadCenterActivities(commonQuery)')
    expect(source).toContain('const payload = await fetchDownloadCenterFiles(summaryQuery)')
    expect(source).toContain('requestSequence !== currentPageRequestSequence')
    expect(source).toContain("showNotice(readError(error, '下载中心汇总读取失败，列表数据不受影响。')")
  })

  it('uses file-specific metric labels in the downloadable-files view', () => {
    expect(source).toContain("const isFileView = activeView.value === 'files'")
    expect(source).toContain("isFileView ? '关联执行记录' : '全部执行记录'")
    expect(source).toContain("isFileView ? '今日新增文件' : '今日新增'")
    expect(source).toContain("isFileView ? '失败任务关联文件' : '失败任务'")
    expect(source).toContain("summary.failedActivities > 0 ? '需处理' : undefined")
  })

  it('keeps both view-tab totals accurate while the metric cards follow the active view', () => {
    expect(source).toContain('activityViewTotal')
    expect(source).toContain('fileViewTotal')
    expect(source).toContain('fetchDownloadCenterSummary(summaryQuery)')
    expect(source).toContain('fetchDownloadCenterSummary(otherSummaryQuery)')
    expect(source).toContain('activityViewTotal.value = otherSummary.totalActivities')
    expect(source).toContain('fileViewTotal.value = nextSummary.downloadableFiles')
  })

  it('does not reload summaries for pagination-only changes', () => {
    expect(source).toContain('pendingSummaryRefresh')
    expect(source).toContain('loadCurrentPage({ refreshSummaries })')
    expect(source).toContain('activityViewTotal.value = payload.pagination.total')
    expect(source).toContain('fileViewTotal.value = payload.pagination.total')
  })

  it('refreshes and awaits summary cards after every deletion path', () => {
    expect(source).toContain('async function reloadAfterDeletion()')
    expect(source).toContain('loadCurrentPage({ refreshSummaries: true, waitForSummaries: true })')
    expect(source).toContain('if (options.waitForSummaries && summaryPromise) await summaryPromise')
  })

  it('keeps refresh, reset, and search controls together in the responsive filter grid', () => {
    expect(source).toContain('class="dc-filter-actions"')
    expect(source).toContain('refreshData')
    expect(source).toContain('grid-template-columns: repeat(12, minmax(0, 1fr))')
    expect(source).toContain('grid-column: -4 / -1')
    expect(source).toContain(':deep(.dc-date-picker.el-date-editor)')
    expect(source).toContain('max-width: 100%')
  })

  it('filters both views by workspace and keeps filter control typography compact', () => {
    expect(source).toContain('v-model="filters.personId"')
    expect(source).toContain("personId: filters.personId")
    expect(source).toContain("text('全部工作区')")
    expect(source).toContain('.dc-element-select .el-select__placeholder')
    expect(source).toContain('font-size: 12px')
  })

  it('applies every filter dropdown immediately after selection', () => {
    const filterSelectCount = source.match(/class="dc-element-select"/g)?.length ?? 0
    const autoSearchSelectCount = source.match(/@change="(?:applySearch|handleWorkspaceChange)"/g)?.length ?? 0

    expect(filterSelectCount).toBeGreaterThan(0)
    expect(autoSearchSelectCount).toBe(filterSelectCount)
  })

  it('filters module options by the selected workspace and clears invalid module selections', () => {
    expect(source).toContain("text('工作区')")
    expect(source).toContain("text('全部工作区')")
    expect(source).toContain('v-for="option in workspaceModuleOptions"')
    expect(source).toContain('const workspaceModuleOptions = computed(() => {')
    expect(source).toContain('option.workspaceIds?.some')
    expect(source).toContain('function handleWorkspaceChange(): void')
    expect(source).toContain("filters.moduleId = ''")
  })

  it('hides internal source, storage, and run identifiers from the download center tables', () => {
    const activityTableStart = source.indexOf('<table v-if="activeView')
    const fileTableStart = source.indexOf('<table v-else class="dc-table dc-file-table">')
    const activityTable = source.slice(activityTableStart, fileTableStart)
    const fileTable = source.slice(fileTableStart, source.indexOf('</table>', fileTableStart))

    expect(source).not.toContain('v-model="filters.storageProvider"')
    expect(source).not.toContain('v-model="filters.sourceSystem"')
    expect(source).not.toContain('storageProvider: filters.storageProvider')
    expect(source).not.toContain('sourceSystem: filters.sourceSystem')
    expect(activityTable).not.toContain("<th>{{ text('来源系统') }}</th>")
    expect(activityTable).toContain('colspan="10"')
    expect(fileTable).not.toContain("<th>{{ text('执行编号') }}</th>")
    expect(fileTable).not.toContain("<th>{{ text('存储位置') }}</th>")
    expect(fileTable).not.toContain('compactId(file.activityId)')
    expect(fileTable).toContain('colspan="10"')
  })

  it('shows the resolved run account in both views without wrapping the table row', () => {
    expect(source.match(/text\('执行账号'\)/g)).toHaveLength(2)
    expect(source).toContain(':title="ownerAccountLabel(record)"')
    expect(source).toContain(':title="ownerAccountLabel(file)"')
    expect(source).toContain('`${ownerName} · ${ownerEmail}`')
    expect(source).toContain("text('未记录账号')")
    expect(source).toContain('.dc-owner span')
    expect(source).toContain('text-overflow: ellipsis')
    expect(source).toContain('white-space: nowrap')
    expect(apiSource).toContain('ownerUserId?: string')
    expect(apiSource).toContain('ownerName?: string')
    expect(apiSource).toContain('ownerEmail?: string')
  })

  it('enriches account emails once per directory page instead of requesting per row', () => {
    expect(source).toContain('loadOwnerDirectory()')
    expect(source).toContain('const firstPage = await fetchIdentityUsers({')
    expect(source).toContain('for (let page = 2; page <= pageCount; page += 1)')
    expect(source).toContain('pageSize = 100')
    expect(source).toContain('ownerDirectory.value = nextDirectory')
    expect(source).toContain('payload.records.map(enrichOwnerAccount)')
    expect(source).toContain('payload.files.map(enrichOwnerAccount)')
    expect(source).toContain("if (!ownerUserId) return text('未记录账号')")
    expect(source).toContain('nextDirectory.set(currentUser.id')
  })

  it('separates a persisted file status from its parent task status', () => {
    expect(source).toContain("text('文件状态')")
    expect(source).toContain("text('所属任务状态')")
    expect(source).toContain('fileDisplayStatus(file)')
    expect(source).toContain('fileActivityStatus(file)')
    expect(source).toContain("return file.downloadPath ? 'success' : 'failed'")
  })

  it('switches the internal view without navigating and remounting the page', () => {
    expect(source).toContain('activeView.value = view')
    expect(source).not.toContain('useRouter')
    expect(source).not.toContain('router.replace')
  })

  it('keeps the execution detail dialog inside the viewport with a responsive file grid', () => {
    expect(source).toContain('modal-class="dc-detail-overlay"')
    expect(source).toContain('append-to-body')
    expect(source).toContain(':z-index="2100"')
    expect(source).toContain('z-index: 2100 !important')
    expect(source).toContain('align-center')
    expect(source).toContain('height: min(760px, calc(100dvh - 32px))')
    expect(source).toContain('grid-template-columns: minmax(0, 0.82fr) minmax(0, 1.18fr)')
    expect(source).toContain('class="dc-detail__file-list"')
    expect(source).toContain('grid-template-columns: repeat(2, minmax(0, 1fr))')
    expect(source).toContain('@media (max-width: 820px)')
  })

  it('supports selecting and batch-downloading files in both the page and detail dialog', () => {
    expect(source).toContain('v-model="selectedFileIds"')
    expect(source).toContain('v-model="selectedDetailFileIds"')
    expect(source).toContain('downloadSelectedFiles')
    expect(source).toContain('downloadSelectedDetailFiles')
    expect(source).toContain('downloadDownloadCenterFiles')
    expect(source).toContain('全选当前页')
    expect(source).toContain('批量下载')
  })

  it('adds administrator-only single and batch deletion without changing the normal view', () => {
    expect(source).toContain('defineProps<{')
    expect(source).toContain('adminMode?: boolean')
    expect(source).toContain('v-model="selectedActivityIds"')
    expect(source).toContain('deleteSelectedActivities')
    expect(source).toContain('deleteSelectedFiles')
    expect(source).toContain('deleteDownloadCenterActivity')
    expect(source).toContain('deleteDownloadCenterFiles')
    expect(source).toContain('ElMessageBox.confirm')
    expect(source).toContain('关联文件也会同时删除，且无法恢复。')
    expect(source).toContain('backendTarget?: BackendTarget')
    expect(source).toContain('backendTarget: backendTarget.value')
    expect(source).toContain('v-if="deletionInProgress"')
    expect(source).toContain("text('正在删除')")
    expect(source).toContain("showNotice(text('执行记录已删除'), 'success')")
    expect(source).toContain('.dc-toast--success')
    expect(source).toContain('.dc-delete-progress__card')
  })

  it('keeps backend errors as a compact alert inside the scrollable table area', () => {
    const tableShellIndex = source.indexOf('<div class="dc-table-shell"')
    const feedbackIndex = source.indexOf('class="dc-feedback dc-feedback--error"')
    const tableIndex = source.indexOf('<table v-if="activeView')

    expect(tableShellIndex).toBeGreaterThan(-1)
    expect(feedbackIndex).toBeGreaterThan(tableShellIndex)
    expect(tableIndex).toBeGreaterThan(feedbackIndex)
    expect(source).toContain('class="dc-feedback__message"')
    expect(source).toContain('position: sticky')
    expect(source).toContain('min-height: 46px')
    expect(source).toContain('border-radius: 9px')
  })

  it('uses the TOS teal palette only for the view bar and search actions', () => {
    expect(source).toContain('--dc-toolbar-accent: #0d9488')
    expect(source).toContain('.dc-view-tabs button.active')
    expect(source).toContain('.dc-batchbar__download')
    expect(source).toContain('.dc-filter-actions .dc-button--primary')
    expect(source).toContain('--dc-accent: #ff5a12')
  })
})
