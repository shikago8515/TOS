import { readProcessOutputFilename, type ProcessSummaryItem } from '../../shared/process/processHistory'

export const excelTemplateMapperModuleId = 'excel-template-mapper-test'
export const excelTemplateMapperModuleName = '通用 Excel 处理'
export const EXCEL_TEMPLATE_ACCEPT = '.xlsx,.xlsm'
export const EXCEL_TEMPLATE_ACCEPT_LABEL = '支持 .xlsx / .xlsm'

export type ExcelTemplateSourceMode = 'upload' | 'template-center'

export interface ExcelTemplateFileIdentity {
  name: string
  size: number
  lastModified: number
}

export interface ExcelTemplateMappingContext {
  sourceFile: ExcelTemplateFileIdentity | null
  templateSourceMode: ExcelTemplateSourceMode
  templateFile: ExcelTemplateFileIdentity | null
  templateId: number
  sourceSheetName: string
  sourceHeaderRow: number
  templateSheetName: string
  templateHeaderRow: number
}

export interface ExcelTemplateMapperHeader {
  index: number
  letter: string
  label: string
  sample_value: string
}

export interface ExcelTemplateMapperFieldMapping {
  targetColumn: number
  targetHeader: string
  sourceColumn: number
  sourceHeader: string
  required: boolean
}

export interface ExcelTemplateMappingBuildResult {
  mappings: ExcelTemplateMapperFieldMapping[]
  issues: string[]
}

export function toExcelTemplateFileIdentity(
  file: File | null | undefined,
): ExcelTemplateFileIdentity | null {
  if (!file) return null
  return {
    name: file.name,
    size: file.size,
    lastModified: file.lastModified,
  }
}

export function buildExcelTemplateMappingContextKey(
  context: ExcelTemplateMappingContext,
): string {
  if (!context.sourceFile) return ''
  const sourceSheetName = context.sourceSheetName.trim()
  const templateSheetName = context.templateSheetName.trim()
  if (!sourceSheetName || !templateSheetName
    || !Number.isInteger(context.sourceHeaderRow) || context.sourceHeaderRow <= 0
    || !Number.isInteger(context.templateHeaderRow) || context.templateHeaderRow <= 0) return ''
  const templateIdentity = context.templateSourceMode === 'upload'
    ? context.templateFile
    : context.templateId > 0 ? context.templateId : null
  if (!templateIdentity) return ''
  return JSON.stringify([
    context.sourceFile,
    context.templateSourceMode,
    templateIdentity,
    sourceSheetName,
    context.sourceHeaderRow,
    templateSheetName,
    context.templateHeaderRow,
  ])
}

export function isInspectionResponseCurrent(
  requestGeneration: number,
  currentGeneration: number,
  requestedContextKey: string,
  currentContextKey: string,
): boolean {
  return requestedContextKey.length > 0
    && requestGeneration === currentGeneration
    && requestedContextKey === currentContextKey
}

export function isSupportedExcelTemplateFilename(filename: string): boolean {
  return /\.(xlsx|xlsm)$/i.test(filename.trim())
}

export function normalizeExcelFieldLabel(label: string): string {
  return String(label || '')
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, '')
}

export function buildAutoFieldMappings(
  sourceHeaders: readonly ExcelTemplateMapperHeader[],
  templateHeaders: readonly ExcelTemplateMapperHeader[],
): ExcelTemplateMapperFieldMapping[] {
  return buildAutoFieldMappingResult(sourceHeaders, templateHeaders).mappings
}

export function buildAutoFieldMappingResult(
  sourceHeaders: readonly ExcelTemplateMapperHeader[],
  templateHeaders: readonly ExcelTemplateMapperHeader[],
): ExcelTemplateMappingBuildResult {
  const usableSources = sourceHeaders.filter((header) => header.label.trim())
  const usableTargets = templateHeaders.filter((header) => header.label.trim())
  const sourceGroups = groupHeadersByNormalizedLabel(usableSources)
  const targetGroups = groupHeadersByNormalizedLabel(usableTargets)
  const issues: string[] = []

  for (const headers of sourceGroups.values()) {
    if (headers.length > 1) issues.push(`源文件存在重复字段：${headers[0].label}`)
  }
  for (const headers of targetGroups.values()) {
    if (headers.length > 1) issues.push(`模板存在重复字段：${headers[0].label}`)
  }

  const mappings = usableTargets.map((target) => {
    const key = normalizeExcelFieldLabel(target.label)
    const sourceCandidates = sourceGroups.get(key) ?? []
    const targetCandidates = targetGroups.get(key) ?? []
    const source = sourceCandidates.length === 1 && targetCandidates.length === 1
      ? sourceCandidates[0]
      : undefined
    return {
      targetColumn: target.index,
      targetHeader: target.label,
      sourceColumn: source?.index ?? 0,
      sourceHeader: source?.label ?? '',
      required: true,
    }
  })
  return { mappings, issues: Array.from(new Set(issues)) }
}

function groupHeadersByNormalizedLabel(
  headers: readonly ExcelTemplateMapperHeader[],
): Map<string, ExcelTemplateMapperHeader[]> {
  const groups = new Map<string, ExcelTemplateMapperHeader[]>()
  for (const header of headers) {
    const key = normalizeExcelFieldLabel(header.label)
    groups.set(key, [...(groups.get(key) ?? []), header])
  }
  return groups
}

export function toBackendFieldMappings(mappings: readonly ExcelTemplateMapperFieldMapping[]) {
  return mappings.map((mapping) => ({
    target_column: mapping.targetColumn,
    source_column: mapping.sourceColumn,
    target_header: mapping.targetHeader,
    source_header: mapping.sourceHeader,
    required: mapping.required,
  }))
}

export function buildExcelTemplateMapperSummary(response: {
  source_row_count?: number
  written_row_count?: number
  mapped_field_count?: number
  output_file?: string
}): ProcessSummaryItem[] {
  return [
    {
      label: '源数据行数',
      value: String(response.source_row_count ?? '-'),
    },
    {
      label: '写入行数',
      value: String(response.written_row_count ?? '-'),
    },
    {
      label: '映射字段数',
      value: String(response.mapped_field_count ?? '-'),
    },
    {
      label: '结果文件',
      value: readProcessOutputFilename(response) ? '已生成' : '未生成',
    },
  ]
}
