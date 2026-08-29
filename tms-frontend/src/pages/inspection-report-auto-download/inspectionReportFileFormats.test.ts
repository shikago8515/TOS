import { describe, expect, it } from 'vitest'

import {
  INSPECTION_REPORT_EXCEL_ACCEPT,
  INSPECTION_REPORT_EXCEL_FORMAT_HINT,
  INSPECTION_REPORT_EXCEL_INVALID_MESSAGE,
  isInspectionReportExcelFileName,
} from './inspectionReportFileFormats'

describe('inspection report Excel file contract', () => {
  it('accepts xls and xlsx but rejects xlsm', () => {
    expect(INSPECTION_REPORT_EXCEL_ACCEPT).toBe('.xls,.xlsx')
    expect(isInspectionReportExcelFileName('inspection-report.XLS')).toBe(true)
    expect(isInspectionReportExcelFileName('inspection-report.xlsx')).toBe(true)
    expect(isInspectionReportExcelFileName('inspection-report.xlsm')).toBe(false)
  })

  it('keeps the visible format guidance aligned with validation', () => {
    expect(INSPECTION_REPORT_EXCEL_FORMAT_HINT).toContain('.xls / .xlsx')
    expect(INSPECTION_REPORT_EXCEL_INVALID_MESSAGE).toContain('不支持 .xlsm')
  })
})
