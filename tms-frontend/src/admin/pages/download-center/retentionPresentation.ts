import type { DownloadCenterRetentionRun } from '../../api/downloadCenterRetentionApi'

const beijingTimeZone = 'Asia/Shanghai'

const statusLabels: Record<string, string> = {
  running: '执行中',
  success: '执行成功',
  failed: '执行失败',
  'dry-run': '预演完成',
  busy: '已有任务执行中',
  syncing: '正在同步文件索引',
}

const triggerLabels: Record<string, string> = {
  schedule: '自动执行',
  manual: '手动执行',
}

export function formatRetentionTimestamp(value?: string | null): string {
  const source = String(value || '').trim()
  if (!source) return ''
  const isoSource = source.includes('T') ? source : source.replace(' ', 'T')
  const normalized = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(isoSource) ? isoSource : `${isoSource}Z`
  const instant = new Date(normalized)
  if (Number.isNaN(instant.getTime())) return source

  const parts = new Intl.DateTimeFormat('zh-CN', {
    timeZone: beijingTimeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(instant)
  const readPart = (type: Intl.DateTimeFormatPartTypes): string => (
    parts.find((part) => part.type === type)?.value || ''
  )
  return `${readPart('year')}-${readPart('month')}-${readPart('day')} ${readPart('hour')}:${readPart('minute')}:${readPart('second')}`
}

export function formatRetentionRunSummary(run: DownloadCenterRetentionRun | null): string {
  if (!run) return '尚无清理记录'
  const status = statusLabels[run.status] || run.status || '未知状态'
  const trigger = triggerLabels[run.trigger_type || ''] || '清理任务'
  const rawTime = run.status === 'running'
    ? run.started_at
    : run.finished_at || run.started_at
  const time = formatRetentionTimestamp(rawTime)
  return `${trigger} · ${status}${time ? ` · ${time}` : ''}`
}

export function isRetentionRunActive(run: DownloadCenterRetentionRun | null): boolean {
  return run?.status === 'running'
}
