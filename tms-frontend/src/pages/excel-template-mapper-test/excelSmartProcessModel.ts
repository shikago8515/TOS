import { inferTargetDateRangeFromFilename } from '../jason-result-set-excel/jasonResultSetExcelModel'
import type {
  ExcelSmartArchiveStatus,
  ExcelSmartCandidate,
  ExcelSmartFile,
  ExcelSmartRoleAssignment,
} from './excelSmartProcessApi'

export const unusedSmartFileRole = '__unused__'
const fastArchivePollWindowMs = 30_000
const fastArchivePollDelayMs = 2_000
const slowArchivePollDelayMs = 10_000
const pendingArchiveJobLimit = 20
const archiveRequestIdPattern = /^[a-f0-9]{32}$/

export interface SmartBusinessModule {
  moduleId: string
  historyModuleId: string
  moduleName: string
}

export interface PendingExcelSmartArchiveJob {
  requestId: string
  historyModuleId: string
  startedAt: number
}

export const smartBusinessModules: readonly SmartBusinessModule[] = [
  {
    moduleId: 'sophia-tina',
    historyModuleId: 'excel-sophia-tina',
    moduleName: 'Sophia - 报表合并',
  },
  {
    moduleId: 'jason-result-set-excel',
    historyModuleId: 'jason-result-set-excel',
    moduleName: 'Jason / Result Set Excel',
  },
  {
    moduleId: 'tms-finance-internal-reconciliation',
    historyModuleId: 'excel-tms-finance-internal-reconciliation',
    moduleName: '内销对账单数据写入',
  },
  {
    moduleId: 'tms-finance-work-sales',
    historyModuleId: 'excel-tms-finance-work-sales',
    moduleName: 'Turnover数据写入',
  },
  {
    moduleId: 'jane-outbound-compare',
    historyModuleId: 'excel-jane-outbound-compare',
    moduleName: 'Jane - OUTBOUND核对',
  },
  {
    moduleId: 'jane',
    historyModuleId: 'excel-jane',
    moduleName: 'Jane - 成品表',
  },
  {
    moduleId: 'jessca',
    historyModuleId: 'excel-jessca',
    moduleName: 'Jessca - 发票核对',
  },
  {
    moduleId: 'jane-bom-summary',
    historyModuleId: 'excel-jane-bom-summary',
    moduleName: 'Jane - BOM汇总',
  },
  {
    moduleId: 'jane-bom-compare',
    historyModuleId: 'excel-jane-bom-compare',
    moduleName: 'Jane - BOM Compare',
  },
]

export function findSmartBusinessModule(moduleId: string): SmartBusinessModule | undefined {
  return smartBusinessModules.find((module) => module.moduleId === moduleId)
}

export function getExcelSmartArchivePollDelay(elapsedMs: number): number {
  return elapsedMs < fastArchivePollWindowMs
    ? fastArchivePollDelayMs
    : slowArchivePollDelayMs
}

export function isTerminalExcelSmartArchiveStatus(status: ExcelSmartArchiveStatus): boolean {
  return status === 'completed' || status === 'partial_failed' || status === 'failed'
}

export function shouldClearPendingExcelSmartArchiveJob(status: ExcelSmartArchiveStatus): boolean {
  return status === 'completed'
}

export function parsePendingExcelSmartArchiveJobs(
  rawValue: string | null,
  validHistoryModuleIds: readonly string[],
  now: number = Date.now(),
): PendingExcelSmartArchiveJob[] {
  if (!rawValue) return []
  let parsedValue: unknown
  try {
    parsedValue = JSON.parse(rawValue)
  } catch {
    return []
  }

  const candidates = Array.isArray(parsedValue) ? parsedValue : [parsedValue]
  const validModuleIds = new Set(validHistoryModuleIds)
  const jobsByRequestId = new Map<string, PendingExcelSmartArchiveJob>()
  for (const candidate of candidates) {
    if (!candidate || typeof candidate !== 'object') continue
    const value = candidate as Record<string, unknown>
    const requestId = String(value.requestId ?? '')
    const historyModuleId = String(value.historyModuleId ?? '')
    if (!archiveRequestIdPattern.test(requestId) || !validModuleIds.has(historyModuleId)) {
      continue
    }
    const rawStartedAt = Number(value.startedAt)
    const startedAt = Number.isFinite(rawStartedAt) && rawStartedAt > 0
      ? rawStartedAt
      : now
    jobsByRequestId.set(requestId, { requestId, historyModuleId, startedAt })
  }
  return Array.from(jobsByRequestId.values())
    .sort((left, right) => right.startedAt - left.startedAt)
    .slice(0, pendingArchiveJobLimit)
}

export function upsertPendingExcelSmartArchiveJob(
  jobs: readonly PendingExcelSmartArchiveJob[],
  nextJob: PendingExcelSmartArchiveJob,
): PendingExcelSmartArchiveJob[] {
  return [
    nextJob,
    ...jobs.filter((job) => job.requestId !== nextJob.requestId),
  ].slice(0, pendingArchiveJobLimit)
}

export function removePendingExcelSmartArchiveJob(
  jobs: readonly PendingExcelSmartArchiveJob[],
  requestId: string,
): PendingExcelSmartArchiveJob[] {
  return jobs.filter((job) => job.requestId !== requestId)
}

export function buildInitialSmartFileRoleSelections(
  files: readonly ExcelSmartFile[],
  candidate: ExcelSmartCandidate,
): Record<string, string> {
  const selections = Object.fromEntries(
    files.map((file) => [
      file.file_id,
      file.status === 'valid' ? '' : unusedSmartFileRole,
    ]),
  )
  for (const role of candidate.roles) {
    for (const fileId of role.assigned_file_ids) {
      if (fileId in selections) {
        selections[fileId] = role.role_id
      }
    }
  }
  return selections
}

export function buildInitialSmartParameters(
  candidate: ExcelSmartCandidate,
  files: readonly ExcelSmartFile[],
): Record<string, string> {
  const parameters = Object.fromEntries(
    candidate.parameter_schema.map((parameter) => [parameter.id, parameter.default_value]),
  )
  if (candidate.module_id !== 'jason-result-set-excel') {
    return parameters
  }

  const resultSetFileId = candidate.roles.find(
    (role) => role.role_id === 'result_set_file',
  )?.assigned_file_ids[0]
  const resultSetFilename = files.find((file) => file.file_id === resultSetFileId)?.filename ?? ''
  const inferredRange = inferTargetDateRangeFromFilename(resultSetFilename)
  parameters.date_from = inferredRange.dateFrom
  parameters.date_to = inferredRange.dateTo
  return parameters
}

export function buildSmartRoleAssignments(
  candidate: ExcelSmartCandidate,
  selections: Readonly<Record<string, string>>,
): ExcelSmartRoleAssignment[] {
  return candidate.roles.map((role) => ({
    role_id: role.role_id,
    file_ids: Object.entries(selections)
      .filter(([, roleId]) => roleId === role.role_id)
      .map(([fileId]) => fileId),
  }))
}

export function buildSmartDispatchIssues(
  files: readonly ExcelSmartFile[],
  candidate: ExcelSmartCandidate,
  selections: Readonly<Record<string, string>>,
  parameters: Readonly<Record<string, string>>,
): string[] {
  const issues: string[] = []
  if (files.some((file) => file.status === 'valid' && !selections[file.file_id])) {
    issues.push('请确认所有有效文件的角色或设为不使用')
  }

  const assignments = buildSmartRoleAssignments(candidate, selections)
  for (const role of candidate.roles) {
    const count = assignments.find((assignment) => assignment.role_id === role.role_id)?.file_ids.length ?? 0
    if (role.required && count < role.min_count) {
      issues.push(`缺少必需文件：${role.label}`)
    }
    if (count > role.max_count) {
      issues.push(`${role.label} 最多允许 ${role.max_count} 个文件`)
    }
  }

  for (const parameter of candidate.parameter_schema) {
    const value = String(parameters[parameter.id] ?? '').trim()
    if (parameter.required && !value) {
      issues.push(`请填写参数：${parameter.label}`)
      continue
    }
    if (parameter.type === 'date' && value && !isValidIsoDate(value)) {
      issues.push(`${parameter.label} 日期无效`)
    }
    if (parameter.options.length > 0 && value) {
      const allowed = parameter.options.some((option) => option.value === value)
      if (!allowed) {
        issues.push(`${parameter.label} 选项无效`)
      }
    }
  }
  if (parameters.date_from && parameters.date_to && parameters.date_from > parameters.date_to) {
    issues.push('开始日期不能晚于结束日期')
  }
  return Array.from(new Set(issues))
}

function isValidIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false
  }
  const [year, month, day] = value.split('-').map(Number)
  const date = new Date(Date.UTC(year, month - 1, day))
  return date.getUTCFullYear() === year
    && date.getUTCMonth() === month - 1
    && date.getUTCDate() === day
}
