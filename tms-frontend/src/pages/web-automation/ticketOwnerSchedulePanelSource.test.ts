import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const panelSource = readFileSync(
  new URL('./components/TicketOwnerSchedulePanel.vue', import.meta.url),
  'utf8',
).replace(/\r\n/g, '\n')

const masterListSource = readFileSync(
  new URL('./components/ticket-owner-scheduler/TicketOwnerScheduleMasterList.vue', import.meta.url),
  'utf8',
).replace(/\r\n/g, '\n')

const detailFormSource = readFileSync(
  new URL('./components/ticket-owner-scheduler/TicketOwnerScheduleDetailForm.vue', import.meta.url),
  'utf8',
).replace(/\r\n/g, '\n')

const historyViewSource = readFileSync(
  new URL('./components/ticket-owner-scheduler/TicketOwnerScheduleHistoryView.vue', import.meta.url),
  'utf8',
).replace(/\r\n/g, '\n')

const allSource = [panelSource, masterListSource, detailFormSource, historyViewSource].join('\n')

describe('TicketOwnerSchedulePanel Master-Detail architecture and execution', () => {
  it('normalizes unchanged schedule times before display, edit, and submit', () => {
    expect(panelSource).toContain('runTime: normalizeTicketOwnerRunTime(schedule.runTime)')
    expect(panelSource).toContain('runTime: normalizeTicketOwnerRunTime(form.runTime)')
  })

  it('queues a selected schedule through the environment-appropriate scheduler API', () => {
    expect(masterListSource).toContain('立即触发')
    expect(panelSource).toContain('/run-now`')
    expect(panelSource).toContain('backendTarget: schedulerBackendTarget')
    expect(panelSource).toContain('startTriggeredJobPolling')
  })

  it('shows manual jobs in the same history view as scheduled jobs', () => {
    expect(panelSource).toContain("activeView.value = 'history'")
    expect(historyViewSource).toContain("queued: '等待执行'")
    expect(historyViewSource).toContain("finalizing: '正在保存结果'")
    expect(panelSource).toContain('服务器采集已完成，可在历史结果中下载文件。')
  })

  it('stores optional auxiliary workbooks per schedule and reuses them', () => {
    expect(detailFormSource).toContain('TicketOwnerScheduleAuxiliaryFiles')
    expect(panelSource).toContain('postFormData')
    expect(panelSource).toContain('/auxiliary-files/${fileType}`')
    expect(panelSource).toContain("uploadScheduleAuxiliaryFileSet(scheduleId, 'release'")
    expect(panelSource).toContain("uploadScheduleAuxiliaryFileSet(scheduleId, 'factory-price'")
    expect(masterListSource).toContain('每次自动复用')
  })

  it('adopts master-detail layout with independent internal scrolling', () => {
    const leftColumnRule = panelSource.match(/\.schedule-builder__left(?:,[^{]+)?\s*\{[^}]+\}/)?.[0] || ''
    const rightColumnRule = panelSource.match(/\.schedule-builder__right(?:,[^{]+)?\s*\{[^}]+\}/)?.[0] || ''
    expect(panelSource).toContain('grid-template-columns: minmax(320px, 0.85fr) minmax(460px, 1.35fr)')
    expect(panelSource).toContain('overflow: hidden')
    expect(masterListSource).toContain('.plan-list')
    expect(masterListSource).toContain('flex: 1 1 auto')
    expect(masterListSource).toContain('.plan-item {\n  width: 100%;')
    expect(masterListSource).toContain('contain: none')
    expect(detailFormSource).toContain('.builder-card__body')
    expect(detailFormSource).toContain('overflow-y: auto')
    expect(leftColumnRule).toContain('grid-template-rows: minmax(0, 1fr)')
    expect(leftColumnRule).toContain('align-content: stretch')
    expect(rightColumnRule).toContain('contain: size')
  })

  it('fits the scheduler in one desktop viewport without scrolling the dialog body', () => {
    const footerRule = detailFormSource.match(/\.scheduler-footer \{[^}]+\}/)?.[0] || ''
    expect(panelSource).toContain('height: calc(100vh - 40px)')
    expect(panelSource).toContain('.scheduler-dialog__body {\n  flex: 1 1 auto;\n  min-height: 0;\n  overflow: hidden;')
    expect(panelSource).toContain(":class=\"{ 'scheduler-dialog__body--schedule': activeView === 'schedule' }\"")
    expect(panelSource).toContain('.scheduler-dialog__body--schedule {\n  padding-bottom: 0;')
    expect(detailFormSource).toContain('grid-template-rows: minmax(0, 1fr) auto')
    expect(footerRule).toContain('box-sizing: border-box')
    expect(footerRule).toContain('margin: 0 -18px')
    expect(footerRule).toContain('padding: 10px 18px 12px')
    expect(panelSource).toContain('@media (max-width: 820px) {\n  .scheduler-dialog__body {\n    overflow: auto;')
  })

  it('renders schedules as soon as their request finishes and deduplicates refreshes', () => {
    expect(panelSource).toContain('let refreshPromise: Promise<boolean> | null = null')
    expect(panelSource).toContain('if (refreshPromise) return refreshPromise')
    expect(panelSource).toContain('Promise.allSettled')
    expect(panelSource).toContain('schedules.value = (schedulePayload.schedules || []).map')
    expect(panelSource).toContain('定时任务已加载，但历史结果读取失败')
    expect(panelSource).toContain('`${API_ROOT}/jobs?limit=200`')
  })
})
