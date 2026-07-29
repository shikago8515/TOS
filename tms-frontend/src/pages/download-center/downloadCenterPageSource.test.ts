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

  it('keeps reset and search controls together in the responsive filter grid', () => {
    expect(source).toContain('class="dc-filter-actions"')
    expect(source).toContain('grid-template-columns: repeat(12, minmax(0, 1fr))')
    expect(source).toContain('grid-column: -3 / -1')
  })
})
