import { describe, expect, it } from 'vitest'

import {
  EXCEL_ACCEPT_ALL_FORMATS,
  EXCEL_ACCEPT_ALL_FORMATS_LABEL,
  EXCEL_FILE_EXTENSIONS,
} from './excelFormats'

describe('shared Excel upload format constants', () => {
  it('uses the same three Excel formats for all workbook upload fields', () => {
    expect(EXCEL_FILE_EXTENSIONS).toEqual(['.xls', '.xlsx', '.xlsm'])
    expect(EXCEL_ACCEPT_ALL_FORMATS).toBe('.xls,.xlsx,.xlsm')
    expect(EXCEL_ACCEPT_ALL_FORMATS_LABEL).toBe('支持 .xls / .xlsx / .xlsm')
  })
})
