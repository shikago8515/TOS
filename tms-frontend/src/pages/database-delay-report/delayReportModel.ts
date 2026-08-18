export type SupplierConfirmed = 'Yes' | 'No' | 'Null'
export type DelayReportDataType = 'text' | 'decimal' | 'date' | 'integer' | 'reason' | 'supplier_confirmed'
export type DelayReportGroup = 'order' | 'quantity' | 'lpd' | 'podd' | 'follow_up'

export interface DelayReportValues {
  factory_code: string | null
  po_number: string
  eucs_po: string | null
  order_classification: string | null
  salesline: string | null
  po_qty: number | null
  bal_qty: number | null
  crd: string | null
  current_lpd: string | null
  new_lpd: string | null
  drc_new_lpd: number | null
  lpd_detail_reason: string | null
  psdd: string | null
  current_podd: string | null
  new_podd: string | null
  drc_new_podd: number | null
  podd_detail_reason: string | null
  ticket_number: string | null
  t2_name: string | null
  shipment_mode: string | null
  working_number: string | null
  supplier_confirmed: SupplierConfirmed
  tms_merchandiser: string | null
  fill_in_date: string | null
}

export type DelayReportFieldKey = keyof DelayReportValues

export interface DelayReportFieldDefinition {
  key: DelayReportFieldKey
  label: string
  group: DelayReportGroup
  dataType: DelayReportDataType
  required?: boolean
  width: number
}

export const DELAY_REPORT_FIELDS: readonly DelayReportFieldDefinition[] = [
  { key: 'factory_code', label: 'Factory Code', group: 'order', dataType: 'text', width: 140 },
  { key: 'po_number', label: 'PO Number', group: 'order', dataType: 'text', required: true, width: 150 },
  { key: 'eucs_po', label: 'EUCS PO (Y/N) /PO Line Aggregator (S4 PO only)', group: 'order', dataType: 'text', width: 260 },
  { key: 'order_classification', label: 'Order Classification', group: 'order', dataType: 'text', width: 170 },
  { key: 'salesline', label: 'Salesline', group: 'order', dataType: 'text', width: 120 },
  { key: 'po_qty', label: 'PO Qty', group: 'quantity', dataType: 'decimal', width: 120 },
  { key: 'bal_qty', label: 'Bal. Qty', group: 'quantity', dataType: 'decimal', width: 120 },
  { key: 'crd', label: 'CRD', group: 'lpd', dataType: 'date', width: 140 },
  { key: 'current_lpd', label: 'Current LPD', group: 'lpd', dataType: 'date', width: 140 },
  { key: 'new_lpd', label: 'New LPD', group: 'lpd', dataType: 'date', width: 140 },
  { key: 'drc_new_lpd', label: 'DRC for New LPD', group: 'lpd', dataType: 'integer', width: 150 },
  { key: 'lpd_detail_reason', label: 'LPD Detail Reason', group: 'lpd', dataType: 'reason', width: 340 },
  { key: 'psdd', label: 'PSDD', group: 'podd', dataType: 'date', width: 140 },
  { key: 'current_podd', label: 'Current PODD', group: 'podd', dataType: 'date', width: 140 },
  { key: 'new_podd', label: 'New PODD', group: 'podd', dataType: 'date', width: 140 },
  { key: 'drc_new_podd', label: 'DRC for New PODD', group: 'podd', dataType: 'integer', width: 160 },
  { key: 'podd_detail_reason', label: 'PODD Detail Reason', group: 'podd', dataType: 'reason', width: 340 },
  { key: 'ticket_number', label: 'Ticket#', group: 'follow_up', dataType: 'text', width: 140 },
  { key: 't2_name', label: 'T2 Name', group: 'follow_up', dataType: 'text', width: 170 },
  { key: 'shipment_mode', label: 'Shipment Mode', group: 'follow_up', dataType: 'text', width: 150 },
  { key: 'working_number', label: 'Working Number', group: 'follow_up', dataType: 'text', width: 160 },
  { key: 'supplier_confirmed', label: 'Supplier Confirmed', group: 'follow_up', dataType: 'supplier_confirmed', width: 170 },
  { key: 'tms_merchandiser', label: 'TMS Merchandiser', group: 'follow_up', dataType: 'text', width: 170 },
  { key: 'fill_in_date', label: 'Fill-in Date', group: 'follow_up', dataType: 'date', width: 140 },
]

export interface DelayReportRecord extends DelayReportValues {
  id: number
  row_version: number
  created_at: string
  updated_at: string
}

export interface EditableDelayReportRow {
  key: string
  id?: number
  rowVersion?: number
  values: DelayReportValues
  dirty: boolean
  isNew: boolean
}

export interface DeletedDelayReportRow {
  id: number
  expectedRowVersion: number
}

export interface DetailReasonOption {
  label: string
  code: number
}

export interface DelayReportBatchRequest {
  creates: Array<{ values: DelayReportValues }>
  updates: Array<{ id: number; expected_row_version: number; values: DelayReportValues }>
  deletes: Array<{ id: number; expected_row_version: number }>
}

export type DelayReportDuplicateMode = 'append' | 'update' | 'skip'

export interface DelayReportImportSettings {
  mapping: Partial<Record<DelayReportFieldKey, number>>
  duplicateMode: DelayReportDuplicateMode
  matchFields: DelayReportFieldKey[]
}

let localSequence = 0

export function emptyDelayReportValues(): DelayReportValues {
  return {
    factory_code: null,
    po_number: '',
    eucs_po: null,
    order_classification: null,
    salesline: null,
    po_qty: null,
    bal_qty: null,
    crd: null,
    current_lpd: null,
    new_lpd: null,
    drc_new_lpd: null,
    lpd_detail_reason: null,
    psdd: null,
    current_podd: null,
    new_podd: null,
    drc_new_podd: null,
    podd_detail_reason: null,
    ticket_number: null,
    t2_name: null,
    shipment_mode: null,
    working_number: null,
    supplier_confirmed: 'Null',
    tms_merchandiser: null,
    fill_in_date: null,
  }
}

export function createEmptyDelayReportRow(): EditableDelayReportRow {
  localSequence += 1
  return {
    key: `delay-new-${Date.now()}-${localSequence}`,
    values: emptyDelayReportValues(),
    dirty: true,
    isNew: true,
  }
}

export function toEditableDelayReportRow(record: DelayReportRecord): EditableDelayReportRow {
  const values: DelayReportValues = {
    ...emptyDelayReportValues(),
    ...Object.fromEntries(DELAY_REPORT_FIELDS.map((field) => [field.key, record[field.key]])),
  }
  return {
    key: `delay-${record.id}`,
    id: record.id,
    rowVersion: record.row_version,
    values,
    dirty: false,
    isNew: false,
  }
}

export function validateDelayReportRow(row: EditableDelayReportRow): string[] {
  const errors: string[] = []
  if (!row.values.po_number.trim()) errors.push('PO Number')
  if (!['Yes', 'No', 'Null'].includes(row.values.supplier_confirmed)) errors.push('Supplier Confirmed')
  for (const field of DELAY_REPORT_FIELDS) {
    const value = row.values[field.key]
    if (field.dataType === 'date' && value && !/^\d{4}-\d{2}-\d{2}$/.test(String(value))) {
      errors.push(field.label)
    }
    if (field.dataType === 'decimal' && value !== null && !Number.isFinite(Number(value))) {
      errors.push(field.label)
    }
  }
  if (row.id && !row.rowVersion) errors.push('更新版本')
  return [...new Set(errors)]
}

export function isBlankDelayReportRow(row: EditableDelayReportRow): boolean {
  return DELAY_REPORT_FIELDS.every((field) => {
    const value = row.values[field.key]
    return value === null || value === '' || (field.key === 'supplier_confirmed' && value === 'Null')
  })
}

export function buildDelayReportBatchRequest(
  changedRows: EditableDelayReportRow[],
  deletedRows: DeletedDelayReportRow[],
): DelayReportBatchRequest {
  const rows = changedRows.filter((row) => row.dirty && !isBlankDelayReportRow(row))
  return {
    creates: rows
      .filter((row) => !row.id)
      .map((row) => ({ values: { ...row.values, po_number: row.values.po_number.trim() } })),
    updates: rows
      .filter((row): row is EditableDelayReportRow & { id: number; rowVersion: number } => Boolean(row.id && row.rowVersion))
      .map((row) => ({
        id: row.id,
        expected_row_version: row.rowVersion,
        values: { ...row.values, po_number: row.values.po_number.trim() },
      })),
    deletes: deletedRows.map((row) => ({ id: row.id, expected_row_version: row.expectedRowVersion })),
  }
}

export function applyReasonSelection(
  row: EditableDelayReportRow,
  field: 'lpd_detail_reason' | 'podd_detail_reason',
  reasonLabel: string,
  options: DetailReasonOption[],
): EditableDelayReportRow {
  const option = options.find((candidate) => candidate.label === reasonLabel)
  const codeField = field === 'lpd_detail_reason' ? 'drc_new_lpd' : 'drc_new_podd'
  return {
    ...row,
    dirty: true,
    values: {
      ...row.values,
      [field]: reasonLabel || null,
      [codeField]: option?.code ?? null,
    },
  }
}

export function validateImportSettings(settings: DelayReportImportSettings): string[] {
  const errors: string[] = []
  if (!settings.mapping.po_number) errors.push('必须匹配 PO Number')
  if (settings.duplicateMode !== 'append' && settings.matchFields.length === 0) {
    errors.push('请选择用于判断重复的匹配字段')
  }
  if (settings.matchFields.some((field) => !settings.mapping[field])) {
    errors.push('匹配字段必须已经映射来源列')
  }
  const sourceColumns = Object.values(settings.mapping).filter((value): value is number => Boolean(value))
  if (new Set(sourceColumns).size !== sourceColumns.length) {
    errors.push('同一个来源列不能重复映射')
  }
  return errors
}
