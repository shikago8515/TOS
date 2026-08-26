import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const source = readFileSync(
  new URL('./components/TicketOwnerSchedulePanel.vue', import.meta.url),
  'utf8',
).replace(/\r\n/g, '\n')

describe('TicketOwnerSchedulePanel immediate execution', () => {
  it('normalizes unchanged schedule times before display, edit, and submit', () => {
    expect(source).toContain('runTime: normalizeTicketOwnerRunTime(schedule.runTime)')
    expect(source).toContain('runTime: normalizeTicketOwnerRunTime(form.runTime)')
  })

  it('queues a selected schedule through the environment-appropriate scheduler API', () => {
    expect(source).toContain('立即触发')
    expect(source).toContain('/run-now`')
    expect(source).toContain('backendTarget: schedulerBackendTarget')
    expect(source).toContain('startTriggeredJobPolling')
  })

  it('shows manual jobs in the same history view as scheduled jobs', () => {
    expect(source).toContain("activeView.value = 'history'")
    expect(source).toContain("queued: '等待执行'")
    expect(source).toContain("finalizing: '正在保存结果'")
    expect(source).toContain('服务器采集已完成，可在历史结果中下载文件。')
  })

  it('stores optional auxiliary workbooks per schedule and reuses them', () => {
    expect(source).toContain('TicketOwnerScheduleAuxiliaryFiles')
    expect(source).toContain('postFormData')
    expect(source).toContain('/auxiliary-files/${fileType}`')
    expect(source).toContain("uploadScheduleAuxiliaryFileSet(scheduleId, 'release'")
    expect(source).toContain("uploadScheduleAuxiliaryFileSet(scheduleId, 'factory-price'")
    expect(source).toContain('每次自动复用')
  })

  it('keeps the desktop schedule column aligned with the form and scrolls its list internally', () => {
    const leftColumnRule = source.match(/\.schedule-builder__left \{[^}]+\}/)?.[0] || ''
    const leftCardRule = source.match(/\.schedule-builder__left \.builder-card \{[^}]+\}/)?.[0] || ''
    const planPanelRule = source.match(/\.schedule-builder__right \.plan-panel \{[^}]+\}/)?.[0] || ''
    expect(source).toContain('grid-template-rows: auto minmax(0, 1fr)')
    expect(source).toContain('contain: size')
    expect(source).toContain('overflow: hidden')
    expect(source).toContain('.schedule-builder__right .plan-list')
    expect(source).toContain('flex: 1 1 auto')
    expect(source).toContain('.plan-item {\n  width: 100%;')
    expect(source).toContain('contain: none')
    expect(leftColumnRule).toContain('grid-template-rows: minmax(0, 1fr)')
    expect(leftColumnRule).toContain('align-content: stretch')
    expect(leftCardRule).toContain('align-self: stretch')
    expect(leftCardRule).not.toContain('height: 100%')
    expect(planPanelRule).toContain('align-self: stretch')
    expect(planPanelRule).not.toContain('height: 100%')
  })

  it('fits the scheduler in one desktop viewport without scrolling the dialog body', () => {
    const footerRule = source.match(/\.scheduler-footer \{[^}]+\}/)?.[0] || ''
    expect(source).toContain('height: calc(100vh - 40px)')
    expect(source).toContain('.scheduler-dialog__body {\n  flex: 1 1 auto;\n  min-height: 0;\n  overflow: hidden;')
    expect(source).toContain(":class=\"{ 'scheduler-dialog__body--schedule': activeView === 'schedule' }\"")
    expect(source).toContain('.scheduler-dialog__body--schedule {\n  padding-bottom: 0;')
    expect(source).toContain('grid-template-rows: minmax(0, 1fr) auto')
    expect(source).toContain('.schedule-builder__left .builder-card__body')
    expect(footerRule).toContain('box-sizing: border-box')
    expect(footerRule).toContain('margin: 0 -18px')
    expect(footerRule).not.toContain('margin: 0 -18px -18px')
    expect(footerRule).toContain('padding: 12px 18px 16px')
    expect(source).toContain('@media (max-width: 820px) {\n  .scheduler-dialog__body {\n    overflow: auto;')
    expect(source).toContain('margin-inline: -12px')
  })

  it('renders schedules as soon as their request finishes and deduplicates refreshes', () => {
    expect(source).toContain('let refreshPromise: Promise<boolean> | null = null')
    expect(source).toContain('if (refreshPromise) return refreshPromise')
    expect(source).toContain('Promise.allSettled')
    expect(source).toContain('schedules.value = (schedulePayload.schedules || []).map')
    expect(source).toContain('定时任务已加载，但历史结果读取失败')
    expect(source).toContain('`${API_ROOT}/jobs?limit=200`')
  })
})
