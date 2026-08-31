import type {
  GlobalRunAssistantCandidate,
  GlobalRunAssistantEvidenceRequest,
  GlobalRunAssistantSummary,
  GlobalRunAssistantToolTrace,
  MonitorLogFileAttachment,
  RunObserverRun,
  RunObserverStatus,
} from './runMonitorTypes'

const statusLabels: Record<RunObserverStatus, string> = {
  running: '运行中',
  success: '成功',
  partial: '部分完成',
  failed: '失败',
  interrupted: '已中断',
  canceled: '已取消',
  unknown: '未知',
}

const toolLabels: Record<string, string> = {
  resolve_user: '识别用户',
  list_user_runs: '读取运行记录',
  aggregate_user_failures: '汇总错误',
  get_run_detail: '读取运行详情',
  query_structured_runs: '读取运行记录',
  request_run_evidence: '请求日志证据',
  request_error_log: '读取报错信息日志',
  analyze_helper_evidence: '分析日志证据',
  analyze_error_log: '分析报错信息日志',
}

const automationErrorSourcePattern = /^automation\.([A-Za-z0-9][A-Za-z0-9._-]{0,95})$/
const maxMonitorLogFileBytes = 20 * 1024 * 1024

export type MonitorErrorLogSourceKind = 'diagnostics' | 'automation' | ''

export interface GlobalAssistantFact {
  label: string
  value: string
  tone: 'neutral' | 'danger' | 'success'
}

export function buildGlobalAssistantFacts(summary: GlobalRunAssistantSummary): GlobalAssistantFact[] {
  const healthyRuns = Math.max(0, summary.totalRuns - summary.failureRuns)
  return [
    { label: '运行总数', value: String(summary.totalRuns), tone: 'neutral' },
    {
      label: '需要关注',
      value: String(summary.failureRuns),
      tone: summary.failureRuns > 0 ? 'danger' : 'success',
    },
    { label: '其余运行', value: String(healthyRuns), tone: 'success' },
  ]
}

export function globalRunStatusLabel(status: RunObserverStatus): string {
  return statusLabels[status] || statusLabels.unknown
}

export function globalToolLabel(trace: GlobalRunAssistantToolTrace): string {
  const sourceKind = monitorErrorLogSourceKind(trace.component || '')
  if (['request_run_evidence', 'request_error_log'].includes(trace.tool)) {
    if (sourceKind === 'automation') return '读取模块报错日志'
    if (sourceKind === 'diagnostics') return '读取诊断日志'
  }
  if (['analyze_helper_evidence', 'analyze_error_log'].includes(trace.tool)) {
    if (sourceKind === 'automation') return '分析模块报错日志'
    if (sourceKind === 'diagnostics') return '分析诊断日志'
  }
  return toolLabels[trace.tool] || trace.tool
}

export function monitorErrorLogSourceKind(value: string): MonitorErrorLogSourceKind {
  const sourceId = String(value || '')
  if (sourceId === 'electron.diagnostics') return 'diagnostics'
  if (sourceId === 'automation.launcher') return ''
  return automationErrorSourcePattern.test(sourceId) ? 'automation' : ''
}

export function isDownloadableMonitorErrorLogEvidence(
  request: GlobalRunAssistantEvidenceRequest | null | undefined,
): boolean {
  const errorLogExport = request?.errorLogExport
  const sourceId = errorLogExport?.sourceId || ''
  return Boolean(
    request?.requestId
    && request.status === 'fulfilled'
    && request.logScope === 'errors_only'
    && monitorErrorLogSourceKind(request.component)
    && request.component === sourceId
    && errorLogExport?.available === true
    && errorLogExport.format === 'log'
    && errorLogExport.errorOnly === true,
  )
}

function isSafeMonitorLogFilename(value: string): boolean {
  const filename = String(value || '')
  const hasControlCharacter = [...filename].some((character) => {
    const characterCode = character.charCodeAt(0)
    return characterCode <= 0x1f || characterCode === 0x7f
  })
  return Boolean(
    filename
    && filename === filename.trim()
    && [...filename].length <= 160
    && !hasControlCharacter
    && !/[<>:"/\\|?*]/.test(filename)
    && !filename.endsWith('.')
    && !filename.endsWith(' ')
    && /\.log$/i.test(filename)
  )
}

export function monitorLogFileSourceLabel(file: MonitorLogFileAttachment | string): string {
  if (typeof file !== 'string' && isSafeMonitorLogFilename(file.filename)) return file.filename
  const sourceId = typeof file === 'string' ? file : file.sourceId
  const matched = automationErrorSourcePattern.exec(String(sourceId || ''))
  return matched ? `${matched[1]}.log` : '本机运行日志'
}

export function monitorLogFileStatusLabel(file: MonitorLogFileAttachment): string {
  if (isDownloadableMonitorLogFile(file)) return file.truncated ? '可下载 · 已截取最近 20 MiB' : '可下载'
  if (file.status === 'pending') return '上传中 · 等待小助手'
  const reasons: Record<string, string> = {
    source_file_missing: '本机尚未生成',
    source_file_empty: '日志内容为空',
    no_matching_evidence: '当前绑定后暂无内容',
    component_not_registered: '小助手未注册此日志',
    binding_session_inactive: '账号绑定已变化',
    binding_session_changed: '账号绑定已变化',
    attachment_source_not_allowed: '该日志不可导出',
  }
  if (reasons[file.reason]) return reasons[file.reason]
  if (file.status === 'denied') return '读取未授权'
  if (file.status === 'failed') return '读取失败'
  return '暂无可下载内容'
}

export function isDownloadableMonitorLogFile(file: MonitorLogFileAttachment | null | undefined): boolean {
  if (!file) return false
  const source = automationErrorSourcePattern.exec(String(file.sourceId || ''))
  const expiresAt = Date.parse(file.expiresAt)
  return Boolean(
    source
    && file.requestId
    && file.status === 'fulfilled'
    && isSafeMonitorLogFilename(file.filename)
    && file.contentType === 'text/plain; charset=utf-8'
    && Number.isSafeInteger(file.lineCount)
    && file.lineCount >= 0
    && Number.isSafeInteger(file.sizeBytes)
    && file.sizeBytes >= 0
    && file.sizeBytes <= maxMonitorLogFileBytes
    && /^[a-f0-9]{64}$/.test(file.sha256)
    && file.redacted === true
    && Number.isFinite(expiresAt)
    && expiresAt > Date.now(),
  )
}

export function formatMonitorLogFileSize(sizeBytes: number): string {
  if (!Number.isFinite(sizeBytes) || sizeBytes <= 0) return '0 B'
  if (sizeBytes < 1024) return `${Math.trunc(sizeBytes)} B`
  if (sizeBytes < 1024 * 1024) return `${(sizeBytes / 1024).toFixed(1)} KiB`
  return `${(sizeBytes / (1024 * 1024)).toFixed(1)} MiB`
}

export function globalToolDetail(trace: GlobalRunAssistantToolTrace): string {
  if (trace.failureRuns !== null) return `${trace.failureRuns} 次需关注`
  if (trace.count !== null) return `${trace.count} 条`
  return trace.status === 'succeeded' ? '已完成' : trace.status
}

export function candidateDescription(candidate: GlobalRunAssistantCandidate): string {
  const scopes = [
    candidate.deviceIds.length ? `${candidate.deviceIds.length} 台设备` : '',
    candidate.workspaceIds.length ? `${candidate.workspaceIds.length} 个工作区` : '',
  ].filter(Boolean)
  return scopes.join(' · ') || candidate.userId
}

export function globalRunTitle(run: RunObserverRun): string {
  return run.moduleId || run.currentStepName || run.runId || '未命名运行'
}

export function globalRunOwner(run: RunObserverRun): string {
  return run.ownerName || run.ownerUserId || '未知用户'
}

export function canRequestRunEvidence(run: RunObserverRun): boolean {
  return /^[a-f0-9]{64}$/.test(String(run.canonicalRunKey || '').trim().toLowerCase())
}

export interface BoundEvidenceDevice {
  deviceId: string
  userId: string
  status: string
}

export function canRequestBoundRunEvidence(
  run: RunObserverRun,
  devices: BoundEvidenceDevice[],
  subjectUserId = '',
): boolean {
  if (!canRequestRunEvidence(run) || !run.deviceId) return false
  return devices.some((device) => (
    device.status.toUpperCase() === 'ACTIVE'
    && device.deviceId === run.deviceId
    && (!subjectUserId || device.userId === subjectUserId)
    && (!run.ownerUserId || device.userId === run.ownerUserId)
  ))
}

export function formatGlobalRunTime(value: string): string {
  const milliseconds = Date.parse(value)
  if (!Number.isFinite(milliseconds)) return '时间未知'
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(milliseconds)
}

export function localDateBoundary(value: string, endOfDay = false): string | undefined {
  const normalized = value.trim()
  if (!/^\d{4}-\d{2}-\d{2}$/.test(normalized)) return undefined
  const suffix = endOfDay ? 'T23:59:59.999' : 'T00:00:00.000'
  const date = new Date(`${normalized}${suffix}+08:00`)
  return Number.isFinite(date.getTime()) ? date.toISOString() : undefined
}
