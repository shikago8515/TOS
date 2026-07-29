import type { ExcelFileField } from '../../shared/ui/excel-process'
import {
  EXCEL_ACCEPT_ALL_FORMATS,
  EXCEL_ACCEPT_ALL_FORMATS_LABEL,
} from '../../shared/files/excelFormats'
import type { TmsFinanceProcessId } from './tmsFinancePageModel'

export interface TmsFinanceUploadFileState {
  internalSourceFiles: File[]
  reconciliationTargetFiles: File[]
  workSalesBulkSalesFiles: File[]
  workSalesTurnoverFiles: File[]
}

export function buildTmsFinanceUploadFields(
  processId: TmsFinanceProcessId,
  files: TmsFinanceUploadFileState,
): ExcelFileField[] {
  if (processId === 'work-sales') {
    return [
      {
        id: 'work-sales-bulk-sales',
        label: 'iPLEX 导出表',
        files: files.workSalesBulkSalesFiles,
        accept: EXCEL_ACCEPT_ALL_FORMATS,
        acceptLabel: EXCEL_ACCEPT_ALL_FORMATS_LABEL,
        expectedCount: 1,
      },
      {
        id: 'work-sales-turnover',
        label: 'Turnover Excel',
        files: files.workSalesTurnoverFiles,
        accept: EXCEL_ACCEPT_ALL_FORMATS,
        acceptLabel: EXCEL_ACCEPT_ALL_FORMATS_LABEL,
        expectedCount: 1,
      },
    ]
  }

  return [
    {
      id: 'internal-sources',
      label: 'Sample/Bulk 来源文件',
      files: files.internalSourceFiles,
      multiple: true,
      accept: EXCEL_ACCEPT_ALL_FORMATS,
      acceptLabel: EXCEL_ACCEPT_ALL_FORMATS_LABEL,
    },
    {
      id: 'target',
      label: '内销对账单',
      files: files.reconciliationTargetFiles,
      accept: EXCEL_ACCEPT_ALL_FORMATS,
      acceptLabel: EXCEL_ACCEPT_ALL_FORMATS_LABEL,
      expectedCount: 1,
    },
  ]
}
