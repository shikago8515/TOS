import type {
  AllStyleBatchItem,
  AllStylePayload,
  AllStyleRecord,
  AllStyleSummaryRecord,
  BatchRequest,
  FactoryDirectoryRecord,
} from '../../features/oc/ocTypes'
import { parseQuantity } from '../../features/oc/ocFormatters'

export interface EditableAllStyleRow {
  key: string
  id?: number
  updatedAt?: string
  originalFactoryCode?: string
  pack: string
  season: string
  workingNumber: string
  factoryCode: string
  factoryName: string
  merch: string
  fcMonth: string
  fcQuantity: number | null
  dirty: boolean
  isNew: boolean
  readonly: boolean
  sourceCount: number
}

export type AllStyleSpreadsheetColumn =
  | 'pack'
  | 'season'
  | 'workingNumber'
  | 'factoryCode'
  | 'factoryName'
  | 'merch'
  | 'fcMonth'
  | 'fcQuantity'

const clipboardHeaders = [
  'Pack',
  'Season',
  'Working Number',
  'Factory Code',
  'Factory',
  'Merch',
  'FC Month',
  'FC Qty (pcs)',
]

let localRowSequence = 0

export function createLocalRowKey(): string {
  localRowSequence += 1
  return `all-style-${Date.now()}-${localRowSequence}`
}

export function toEditableAllStyleRow(record: AllStyleRecord): EditableAllStyleRow {
  return {
    key: `record-${record.id}`,
    id: record.id,
    updatedAt: record.updated_at || '',
    originalFactoryCode: record.factory_code,
    pack: record.pack,
    season: record.season,
    workingNumber: record.working_number,
    factoryCode: record.factory_code,
    factoryName: record.factory_name,
    merch: record.merch,
    fcMonth: record.fc_month || '',
    fcQuantity: parseQuantity(record.fc_quantity),
    dirty: false,
    isNew: false,
    readonly: false,
    sourceCount: 1,
  }
}

export function toEditableAllStyleSummaryRow(
  record: AllStyleSummaryRecord,
  index: number,
): EditableAllStyleRow {
  const identity = [
    record.pack,
    record.season,
    record.working_number,
    record.factory_code,
    record.factory_name,
    record.merch,
    record.fc_month || '',
  ].join('|')
  return {
    key: `summary-${index}-${identity}`,
    pack: record.pack || '',
    season: record.season || '',
    workingNumber: record.working_number || '',
    factoryCode: record.factory_code || '',
    factoryName: record.factory_name || '',
    merch: record.merch || '',
    fcMonth: record.fc_month || '',
    fcQuantity: parseQuantity(record.fc_quantity),
    dirty: false,
    isNew: false,
    readonly: true,
    sourceCount: Number(record.source_count || 0),
  }
}

export function createEmptyAllStyleRow(): EditableAllStyleRow {
  return {
    key: createLocalRowKey(),
    pack: '',
    season: '',
    workingNumber: '',
    factoryCode: '',
    factoryName: '',
    merch: '',
    fcMonth: '',
    fcQuantity: null,
    dirty: true,
    isNew: true,
    readonly: false,
    sourceCount: 1,
  }
}

export function isBlankAllStyleRow(row: EditableAllStyleRow): boolean {
  return !row.pack.trim()
    && !row.season.trim()
    && !row.workingNumber.trim()
    && !row.factoryCode.trim()
    && !row.merch.trim()
    && !row.fcMonth.trim()
    && row.fcQuantity === null
}

export function clearAllStyleSpreadsheetCell(
  row: EditableAllStyleRow,
  column: AllStyleSpreadsheetColumn,
): boolean {
  if (row.readonly || column === 'factoryName') return false

  if (column === 'factoryCode') {
    if (!row.factoryCode && !row.factoryName) return false
    row.factoryCode = ''
    row.factoryName = ''
  } else if (column === 'fcQuantity') {
    if (row.fcQuantity === null) return false
    row.fcQuantity = null
  } else if (column === 'pack') {
    if (!row.pack) return false
    row.pack = ''
  } else if (column === 'season') {
    if (!row.season) return false
    row.season = ''
  } else if (column === 'workingNumber') {
    if (!row.workingNumber) return false
    row.workingNumber = ''
  } else if (column === 'merch') {
    if (!row.merch) return false
    row.merch = ''
  } else {
    if (!row.fcMonth) return false
    row.fcMonth = ''
  }
  row.dirty = true
  return true
}

export function toBatchItem(row: EditableAllStyleRow): AllStyleBatchItem {
  return {
    ...(row.id ? { id: row.id } : {}),
    pack: row.pack.trim().toUpperCase(),
    season: row.season.trim(),
    working_number: row.workingNumber.trim(),
    factory_code: row.factoryCode.trim().toUpperCase(),
    factory_name: row.factoryName.trim(),
    merch: row.merch.trim(),
    fc_month: row.fcMonth.trim() || null,
    fc_quantity: row.fcQuantity,
  }
}

export function validateEditableRow(
  row: EditableAllStyleRow,
  factories: FactoryDirectoryRecord[] = [],
): string[] {
  const missing: string[] = []
  if (!row.pack.trim()) missing.push('Pack')
  if (!row.season.trim()) missing.push('Season')
  if (!row.workingNumber.trim()) missing.push('Working Number')
  if (!row.factoryCode.trim()) missing.push('Factory Code')
  if (!row.factoryName.trim()) missing.push('Factory')
  if (!row.merch.trim()) missing.push('Merch')
  const factoryCode = row.factoryCode.trim().toUpperCase()
  const factory = factories.find(
    (entry) => entry.factory_code.trim().toUpperCase() === factoryCode,
  )
  const usesOriginalInactiveFactory = Boolean(
    row.id
      && row.originalFactoryCode?.trim().toUpperCase() === factoryCode,
  )
  if (
    factoryCode
      && factories.length
      && (!factory || (factory.is_active === false && !usesOriginalInactiveFactory))
  ) {
    missing.push('Factory Code')
  }
  const hasMonth = Boolean(row.fcMonth.trim())
  const hasQuantity = row.fcQuantity !== null
  if (hasMonth && !hasQuantity) missing.push('FC Qty (pcs)')
  if (!hasMonth && hasQuantity) missing.push('FC Month')
  if (hasMonth && !/^\d{4}-(0[1-9]|1[0-2])$/.test(row.fcMonth.trim())) {
    missing.push('FC Month')
  }
  if (row.fcQuantity !== null && (!Number.isFinite(row.fcQuantity) || row.fcQuantity < 0)) {
    missing.push('FC Qty (pcs)')
  }
  if (row.id && !row.updatedAt) missing.push('更新版本')
  return [...new Set(missing)]
}

export interface DeletedRowVersion {
  id: number
  expectedUpdatedAt: string
}

function toPayload(row: EditableAllStyleRow): AllStylePayload {
  const { id: _id, ...payload } = toBatchItem(row)
  return payload
}

export function buildAllStylesBatchRequest(
  changedRows: EditableAllStyleRow[],
  deletedRows: DeletedRowVersion[],
): BatchRequest<AllStylePayload> {
  return {
    creates: changedRows
      .filter((row) => !row.id)
      .map((row) => ({ values: toPayload(row) })),
    updates: changedRows
      .filter((row): row is EditableAllStyleRow & { id: number } => Boolean(row.id))
      .map((row) => ({
        id: row.id,
        expected_updated_at: row.updatedAt || '',
        values: toPayload(row),
      })),
    deletes: deletedRows.map((row) => ({
      id: row.id,
      expected_updated_at: row.expectedUpdatedAt,
    })),
  }
}

export type QuantityBatchMode = 'set' | 'increase' | 'decrease'

export function applyAllStyleQuantityBatch(
  rows: EditableAllStyleRow[],
  selectedKeys: ReadonlySet<string>,
  mode: QuantityBatchMode,
  amount: number | null,
): EditableAllStyleRow[] {
  return rows.map((row) => {
    if (!selectedKeys.has(row.key)) return row
    if (mode === 'set') return { ...row, fcQuantity: amount, dirty: true }
    if (amount === null || !Number.isFinite(amount) || amount < 0) return row
    if (row.fcQuantity === null || !Number.isFinite(row.fcQuantity)) return row
    const direction = mode === 'increase' ? 1 : -1
    return {
      ...row,
      fcQuantity: Math.max(0, row.fcQuantity + direction * amount),
      dirty: true,
    }
  })
}

export function serializeRowsForClipboard(rows: EditableAllStyleRow[]): string {
  const values = rows.map((row) => [
    row.pack,
    row.season,
    row.workingNumber,
    row.factoryCode,
    row.factoryName,
    row.merch,
    row.fcMonth,
    row.fcQuantity === null ? '' : String(row.fcQuantity),
  ])
  return [clipboardHeaders, ...values]
    .map((cells) => cells.map((cell) => String(cell).replace(/[\t\r\n]+/g, ' ')).join('\t'))
    .join('\n')
}

export function parseClipboardRows(
  text: string,
  factories: FactoryDirectoryRecord[],
): EditableAllStyleRow[] {
  const lines = text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .filter((line) => line.trim())
  if (!lines.length) return []

  const rows = lines.map((line) => line.split('\t'))
  if (looksLikeHeader(rows[0] || [])) rows.shift()
  const factoryMap = new Map(
    factories.map((factory) => [factory.factory_code.trim().toUpperCase(), factory.factory_name]),
  )

  return rows.map((cells) => {
    const row = createEmptyAllStyleRow()
    row.pack = String(cells[0] || '').trim().toUpperCase()
    row.season = String(cells[1] || '').trim()
    row.workingNumber = String(cells[2] || '').trim()
    row.factoryCode = String(cells[3] || '').trim().toUpperCase()
    row.factoryName = factoryMap.get(row.factoryCode) || String(cells[4] || '').trim()
    row.merch = String(cells[5] || '').trim()
    row.fcMonth = normalizeMonth(String(cells[6] || '').trim())
    row.fcQuantity = normalizeQuantity(String(cells[7] || ''))
    return row
  })
}

function looksLikeHeader(cells: string[]): boolean {
  const normalized = cells.map((cell) => cell.trim().toLowerCase())
  return normalized.includes('pack')
    && normalized.some((cell) => cell === 'working number' || cell === 'working_number')
}

function normalizeMonth(value: string): string {
  const match = /^(\d{4})[-/.](\d{1,2})$/.exec(value)
  if (!match) return value
  return `${match[1]}-${String(Number(match[2])).padStart(2, '0')}`
}

function normalizeQuantity(value: string): number | null {
  const normalized = value.replace(/,/g, '').trim()
  if (!normalized) return null
  const parsed = Number(normalized)
  return Number.isFinite(parsed) ? parsed : null
}
