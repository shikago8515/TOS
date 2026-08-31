export const INSPECTION_REPORT_EXCEL_ACCEPT = '.xls,.xlsx'

export const INSPECTION_REPORT_EXCEL_FORMAT_HINT = '支持 .xls / .xlsx；请包含 PO、PO NUMBER、PO# 或 PO号列'

export const INSPECTION_REPORT_EXCEL_INVALID_MESSAGE = '请选择 .xls / .xlsx 文件；不支持 .xlsm。'

export function isInspectionReportExcelFileName(fileName: string): boolean {
  return /\.(xls|xlsx)$/i.test(fileName)
}
