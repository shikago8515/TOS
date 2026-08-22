import type { RunBusinessStatus, RunObserverRun } from './runMonitorTypes'
import { tosModules } from '../../../domain/moduleCatalog'

const navigationGroupLabels: Record<string, string> = {
  home: '首页',
  database: 'Database',
  jessica: 'Jessica',
  sophia: 'Sophia',
  jane: 'Jane',
  eric: 'Eric',
  jason: 'Jason',
  'finance-excel': 'Lucia',
  'pdf-data-compare': 'PDF 数据处理',
  'general-tools': '通用工具',
}

const technicalModuleLabels: Array<[RegExp, string]> = [
  [/tms[-_ ]?backend|backend/i, '系统 · TMS 后端'],
  [/automation[-_ ]?launcher|launcher/i, '系统 · 自动化启动器'],
  [/vue[-_ ]?renderer|renderer|frontend/i, '系统 · 前端界面'],
  [/browser|playwright/i, '通用工具 · 浏览器自动化'],
  [/excel|spreadsheet/i, '通用工具 · Excel 处理'],
  [/invoice/i, '通用工具 · Invoice 核对'],
  [/packing/i, '通用工具 · 装箱单处理'],
]

const reasonLabels: Record<string, string> = {
  business_data_missing: '业务资料不完整',
  missing_business_data: '业务资料不完整',
  required_item_missing: '缺少必需资料',
  business_rule_not_met: '业务条件未满足',
  business_incomplete: '业务任务未全部完成',
}

export function businessModuleLabel(moduleId: string, ownerName = ''): string {
  const value = moduleId.trim()
  const catalogModule = tosModules.find((entry) => entry.id === value)
  if (catalogModule) {
    const group = navigationGroupLabels[catalogModule.group] || ''
    const moduleLabel = catalogModule.navLabel
    return group ? `${group} · ${moduleLabel}` : moduleLabel.replace(/\s*\/\s*/, ' · ')
  }

  const technicalLabel = technicalModuleLabels.find(([pattern]) => pattern.test(value))?.[1]
  if (technicalLabel) return technicalLabel
  return ownerName.trim() ? `${ownerName.trim()} · ${value || '未标明模块'}` : `系统 · ${value || '未标明模块'}`
}

export function businessIssueTitle(run: RunObserverRun): string {
  return reasonLabels[run.completionReason] || '业务任务未全部完成'
}

export function businessImpact(run: RunObserverRun): string {
  const completed = run.completedCount
  const missing = run.missingCount
  const total = run.totalCount
  if (missing !== null && total !== null) return `共 ${total} 项，缺少 ${missing} 项`
  if (completed !== null && missing !== null) return `已完成 ${completed} 项，缺少 ${missing} 项`
  if (missing !== null) return `缺少 ${missing} 项`
  return '影响数量待确认'
}

export function businessStatusLabel(status: RunBusinessStatus): string {
  if (status === 'pending') return '待了解'
  if (status === 'acknowledged') return '已了解'
  if (status === 'resolved') return '已处理'
  return '无需处理'
}

export function businessStatusTone(status: RunBusinessStatus): 'warning' | 'primary' | 'success' | 'info' {
  if (status === 'pending') return 'warning'
  if (status === 'acknowledged') return 'primary'
  if (status === 'resolved') return 'success'
  return 'info'
}

export function formatBusinessTime(value: string): string {
  const timestamp = Date.parse(value)
  if (!Number.isFinite(timestamp)) return '-'
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hour12: false,
  }).format(timestamp)
}
