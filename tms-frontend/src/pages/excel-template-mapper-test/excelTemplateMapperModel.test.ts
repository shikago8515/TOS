import { describe, expect, it } from 'vitest'

import {
  buildAutoFieldMappings,
  buildAutoFieldMappingResult,
  buildExcelTemplateMappingContextKey,
  isInspectionResponseCurrent,
  isSupportedExcelTemplateFilename,
  normalizeExcelFieldLabel,
  type ExcelTemplateMapperHeader,
} from './excelTemplateMapperModel'

const sourceHeaders: ExcelTemplateMapperHeader[] = [
  { index: 1, letter: 'A', label: 'PO Number', sample_value: 'PO-001' },
  { index: 2, letter: 'B', label: 'Style_Name', sample_value: 'Jacket' },
  { index: 3, letter: 'C', label: 'Qty', sample_value: '12' },
]

describe('excelTemplateMapperModel', () => {
  it('normalizes case, whitespace and underscores for matching', () => {
    expect(normalizeExcelFieldLabel(' Style_Name ')).toBe('stylename')
    expect(normalizeExcelFieldLabel('style name')).toBe('stylename')
    expect(normalizeExcelFieldLabel('STYLE-NAME')).toBe('stylename')
  })

  it('builds exact and normalized automatic field mappings', () => {
    const mappings = buildAutoFieldMappings(sourceHeaders, [
      { index: 1, letter: 'A', label: 'PO Number', sample_value: '' },
      { index: 2, letter: 'B', label: 'Style Name', sample_value: '' },
      { index: 3, letter: 'C', label: 'Quantity', sample_value: '' },
    ])

    expect(mappings).toEqual([
      { targetColumn: 1, targetHeader: 'PO Number', sourceColumn: 1, sourceHeader: 'PO Number', required: true },
      { targetColumn: 2, targetHeader: 'Style Name', sourceColumn: 2, sourceHeader: 'Style_Name', required: true },
      { targetColumn: 3, targetHeader: 'Quantity', sourceColumn: 0, sourceHeader: '', required: true },
    ])
  })

  it('binds a mapping to the exact source, template and sheet context', () => {
    const base = {
      sourceFile: { name: 'source.xlsx', size: 10, lastModified: 100 },
      templateSourceMode: 'upload' as const,
      templateFile: { name: 'template.xlsx', size: 20, lastModified: 200 },
      templateId: 0,
      sourceSheetName: 'Source',
      sourceHeaderRow: 1,
      templateSheetName: 'Template',
      templateHeaderRow: 1,
    }

    const original = buildExcelTemplateMappingContextKey(base)
    expect(buildExcelTemplateMappingContextKey({ ...base, sourceSheetName: 'Other' })).not.toBe(original)
    expect(buildExcelTemplateMappingContextKey({
      ...base,
      templateSourceMode: 'template-center',
      templateFile: null,
      templateId: 8,
    })).not.toBe(original)
  })

  it('requires valid source and template sheet contexts before building a mapping key', () => {
    const base = {
      sourceFile: { name: 'source.xlsx', size: 10, lastModified: 100 },
      templateSourceMode: 'upload' as const,
      templateFile: { name: 'template.xlsx', size: 20, lastModified: 200 },
      templateId: 0,
      sourceSheetName: 'Source',
      sourceHeaderRow: 1,
      templateSheetName: 'Template',
      templateHeaderRow: 1,
    }

    expect(buildExcelTemplateMappingContextKey({ ...base, sourceSheetName: '   ' })).toBe('')
    expect(buildExcelTemplateMappingContextKey({ ...base, templateSheetName: '' })).toBe('')
    expect(buildExcelTemplateMappingContextKey({ ...base, sourceHeaderRow: 0 })).toBe('')
    expect(buildExcelTemplateMappingContextKey({ ...base, templateHeaderRow: 0 })).toBe('')
    expect(buildExcelTemplateMappingContextKey({ ...base, sourceHeaderRow: 1.5 })).toBe('')
    expect(buildExcelTemplateMappingContextKey({ ...base, templateHeaderRow: 1.5 })).toBe('')
  })

  it('rejects stale inspection results', () => {
    expect(isInspectionResponseCurrent(3, 3, 'context-a', 'context-a')).toBe(true)
    expect(isInspectionResponseCurrent(2, 3, 'context-a', 'context-a')).toBe(false)
    expect(isInspectionResponseCurrent(3, 3, 'context-a', 'context-b')).toBe(false)
    expect(isInspectionResponseCurrent(3, 3, '', '')).toBe(false)
  })

  it('accepts xlsx and xlsm templates but rejects xls templates', () => {
    expect(isSupportedExcelTemplateFilename('template.xlsx')).toBe(true)
    expect(isSupportedExcelTemplateFilename('template.XLSM')).toBe(true)
    expect(isSupportedExcelTemplateFilename('template.xls')).toBe(false)
  })

  it('skips empty target headers and refuses ambiguous duplicate matches', () => {
    const result = buildAutoFieldMappingResult(
      [
        { index: 1, letter: 'A', label: 'PO Number', sample_value: '1' },
        { index: 2, letter: 'B', label: 'PO_Number', sample_value: '2' },
        { index: 3, letter: 'C', label: 'Style', sample_value: 'Jacket' },
      ],
      [
        { index: 1, letter: 'A', label: 'PO Number', sample_value: '' },
        { index: 2, letter: 'B', label: '', sample_value: '' },
        { index: 3, letter: 'C', label: 'Style', sample_value: '' },
        { index: 4, letter: 'D', label: 'Style', sample_value: '' },
      ],
    )

    expect(result.mappings.map((item) => item.targetColumn)).toEqual([1, 3, 4])
    expect(result.mappings.map((item) => item.sourceColumn)).toEqual([0, 0, 0])
    expect(result.issues).toEqual(expect.arrayContaining([
      '源文件存在重复字段：PO Number',
      '模板存在重复字段：Style',
    ]))
  })
})
