export const EXCEL_FILE_EXTENSIONS = ['.xls', '.xlsx', '.xlsm'] as const

export const EXCEL_ACCEPT_ALL_FORMATS = EXCEL_FILE_EXTENSIONS.join(',')

export const EXCEL_ACCEPT_ALL_FORMATS_LABEL = '支持 .xls / .xlsx / .xlsm'

export const EXCEL_FILE_NAME_PATTERN = /\.(xls|xlsx|xlsm)$/i
