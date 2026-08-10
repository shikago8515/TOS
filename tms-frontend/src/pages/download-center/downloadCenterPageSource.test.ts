import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const source = readFileSync(new URL('./DownloadCenterPage.vue', import.meta.url), 'utf8')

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

  it('keeps refresh, reset, and search controls together in the responsive filter grid', () => {
    expect(source).toContain('class="dc-filter-actions"')
    expect(source).toContain('refreshData')
    expect(source).toContain('grid-template-columns: repeat(14, minmax(0, 1fr))')
    expect(source).toContain('grid-column: -4 / -1')
    expect(source).toContain(':deep(.dc-date-picker.el-date-editor)')
    expect(source).toContain('max-width: 100%')
  })

  it('filters both views by person and keeps filter control typography compact', () => {
    expect(source).toContain('v-model="filters.personId"')
    expect(source).toContain("personId: filters.personId")
    expect(source).toContain("text('全部人物')")
    expect(source).toContain('.dc-element-select .el-select__placeholder')
    expect(source).toContain('font-size: 12px')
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
  it('uses the TOS teal palette only for the view bar and search actions', () => {
    expect(source).toContain('--dc-toolbar-accent: #0d9488')
    expect(source).toContain('.dc-view-tabs button.active')
    expect(source).toContain('.dc-batchbar__download')
    expect(source).toContain('.dc-filter-actions .dc-button--primary')
    expect(source).toContain('--dc-accent: #ff5a12')
  })
})
