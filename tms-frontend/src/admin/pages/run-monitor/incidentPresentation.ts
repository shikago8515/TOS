import type { RunObserverIncident, RunObserverIncidentOccurrence } from './runMonitorTypes'

export type IncidentTranslate = (key: string, params?: Record<string, string | number>) => string

export interface IncidentBusinessPresentation {
  category: IncidentBusinessCategory
  area: string
  typeLabel: string
  title: string
  description: string
  impact: string
  action: string
}

type IncidentBusinessCategory =
  | 'backendUnavailable'
  | 'serviceError'
  | 'pageError'
  | 'timeout'
  | 'access'
  | 'file'
  | 'data'
  | 'automation'
  | 'unknown'

type IncidentLike = Pick<RunObserverIncident, 'kind' | 'summary' | 'component'>

export function buildIncidentPresentation(
  incident: IncidentLike,
  translate: IncidentTranslate,
): IncidentBusinessPresentation {
  const signal = normalizeSignal(incident.kind, incident.summary, incident.component)
  const category = classifyIncident(signal, incident.kind)
  const area = businessArea(signal, translate)
  const prefix = `runMonitor.incidentBusiness_${category}`
  const params = { area }

  return {
    category,
    area,
    typeLabel: translate(`${prefix}_type`, params),
    title: translate(`${prefix}_title`, params),
    description: translate(`${prefix}_description`, params),
    impact: translate(`${prefix}_impact`, params),
    action: translate(`${prefix}_action`, params),
  }
}

export function buildOccurrencePresentation(
  occurrence: RunObserverIncidentOccurrence,
  incident: IncidentLike,
  translate: IncidentTranslate,
): Pick<IncidentBusinessPresentation, 'title' | 'description'> {
  const occurrencePresentation = buildIncidentPresentation({
    kind: occurrence.eventType || incident.kind,
    summary: occurrence.message || incident.summary,
    component: incident.component,
  }, translate)
  const incidentPresentation = buildIncidentPresentation(incident, translate)
  const presentation = occurrencePresentation.category === 'unknown'
    ? incidentPresentation
    : occurrencePresentation

  return { title: presentation.title, description: presentation.description }
}

export function isTechnicalIncidentText(value: string): boolean {
  const text = String(value || '').trim()
  if (!text) return false
  return /(?:\b(?:GET|POST|PUT|PATCH|DELETE)\s+\/|\/api\/|\bhttps?:\/\/|\b(?:frontend|backend|renderer|exception|trace|stack|provider|tool|json|http\s*\d{3}|econn\w*)\b|[a-z][a-z0-9_-]*\.[a-z0-9_.-]|后端|接口|异常类|调用栈|模型服务|工具调用|源码|组件实例|错误代码)/i.test(text)
}

export function businessFriendlyText(value: string, fallback: string, locale = 'zh-CN'): string {
  const text = String(value || '').trim()
  if (!text || isTechnicalIncidentText(text)) return fallback
  if (locale.toLowerCase().startsWith('zh')) {
    const chineseCharacters = (text.match(/[\u3400-\u9fff]/g) || []).length
    const latinWords = (text.match(/[A-Za-z]{3,}/g) || []).length
    if (chineseCharacters === 0 && latinWords >= 3) return fallback
  }
  return text
}

function classifyIncident(signal: string, kind: string): IncidentBusinessCategory {
  const normalizedKind = kind.toLowerCase()
  if (normalizedKind === 'frontend.backend_unreachable'
    || /could not reach|failed to fetch|networkerror|connection refused|econnrefused|backend unreachable/.test(signal)) return 'backendUnavailable'
  if (/timeout|timed out|etimedout|gateway timeout|\b504\b/.test(signal)) return 'timeout'
  if (/\b401\b|\b403\b|unauthori[sz]ed|forbidden|permission|access denied|token expired|authentication/.test(signal)) return 'access'
  if (normalizedKind === 'frontend.backend_5xx'
    || normalizedKind === 'backend.unhandled_exception'
    || /response already started|handled exception|unhandled exception|returned 5\d\d|internal server error|\b5\d\d\b/.test(signal)) return 'serviceError'
  if (/minio|object storage|upload|download|attachment|artifact|file service|filesystem/.test(signal)) return 'file'
  if (/database|mysql|postgres|sql\b|redis|data source|persistence/.test(signal)) return 'data'
  if (/automation|playwright|workflow|scheduled job|scheduler|robot|browser task/.test(signal)) return 'automation'
  if (/frontend\.unhandled|frontend\.vue|vue-renderer|renderer|render failed|page crash|javascript/.test(signal)) return 'pageError'
  return 'unknown'
}

function businessArea(signal: string, translate: IncidentTranslate): string {
  if (/run-observer|run monitor|monitoring/.test(signal)) return translate('runMonitor.businessAreaRunMonitoring')
  if (/download-center|download center/.test(signal)) return translate('runMonitor.businessAreaDownloadCenter')
  if (/identity|auth|permission|account|organization|user|group/.test(signal)) return translate('runMonitor.businessAreaIdentity')
  if (/automation|playwright|workflow|scheduler|robot|browser task/.test(signal)) return translate('runMonitor.businessAreaAutomation')
  if (/minio|storage|upload|download|attachment|artifact|file/.test(signal)) return translate('runMonitor.businessAreaFiles')
  if (/database|mysql|postgres|sql\b|redis|data source/.test(signal)) return translate('runMonitor.businessAreaData')
  if (/frontend|renderer|vue|page|browser/.test(signal)) return translate('runMonitor.businessAreaPage')
  return translate('runMonitor.businessAreaGeneral')
}

function normalizeSignal(...values: string[]): string {
  return values.join(' ').trim().toLowerCase()
}
