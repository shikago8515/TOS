import type {
  BatchRequest,
  FactoryCapacityBatchItem,
  FactoryCapacityPayload,
  FactoryCapacityRecord,
  FactoryDirectoryRecord,
} from '../../features/oc/ocTypes'
import { parseQuantity } from '../../features/oc/ocFormatters'

export interface EditableFactoryOcRow {
  key: string
  id?: number
  updatedAt?: string
  originalFactoryCode?: string
  factoryCode: string
  factoryName: string
  month: string
  capacity: number | null
  dirty: boolean
  isNew: boolean
}

export type FactoryOcSpreadsheetColumn = 'factoryCode' | 'factoryName' | 'month' | 'capacity'

const clipboardHeaders = ['Factory Code', 'Factory', 'Month', 'OC (pcs)']
let localRowSequence = 0

export function createEmptyFactoryOcRow(): EditableFactoryOcRow {
  localRowSequence += 1
  return {
    key: `factory-oc-${Date.now()}-${localRowSequence}`,
    factoryCode: '',
    factoryName: '',
    month: '',
    capacity: null,
    dirty: true,
    isNew: true,
  }
}

export function isBlankFactoryOcRow(row: EditableFactoryOcRow): boolean {
  return !row.factoryCode.trim()
    && !row.factoryName.trim()
    && !row.month.trim()
    && row.capacity === null
}

export function clearFactoryOcSpreadsheetCell(
  row: EditableFactoryOcRow,
  column: FactoryOcSpreadsheetColumn,
): boolean {
  if (column === 'factoryName') return false
  if (column === 'factoryCode') {
    if (!row.factoryCode && !row.factoryName) return false
    row.factoryCode = ''
    row.factoryName = ''
  } else if (column === 'capacity') {
    if (row.capacity === null) return false
    row.capacity = null
  } else {
    if (!row.month) return false
    row.month = ''
  }
  row.dirty = true
  return true
}

export function toEditableFactoryOcRow(record: FactoryCapacityRecord): EditableFactoryOcRow {
  return {
    key: `record-${record.id}`,
    id: record.id,
    updatedAt: record.updated_at || '',
    originalFactoryCode: record.factory_code,
    factoryCode: record.factory_code,
    factoryName: record.factory_name,
    month: record.capacity_month,
    capacity: parseQuantity(record.capacity_value),
    dirty: false,
    isNew: false,
  }
}

export function toFactoryCapacityBatchItem(row: EditableFactoryOcRow): FactoryCapacityBatchItem {
  return {
    ...(row.id ? { id: row.id } : {}),
    factory_code: row.factoryCode.trim().toUpperCase(),
    factory_name: row.factoryName.trim(),
    capacity_month: row.month.trim(),
    capacity_value: row.capacity ?? 0,
  }
}

export function validateFactoryOcRow(
  row: EditableFactoryOcRow,
  factories: FactoryDirectoryRecord[] = [],
): string[] {
  const missing: string[] = []
  if (!row.factoryCode.trim()) missing.push('Factory Code')
  if (!row.factoryName.trim()) missing.push('Factory')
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
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(row.month.trim())) missing.push('Month')
  if (row.capacity === null || !Number.isFinite(row.capacity) || row.capacity < 0) missing.push('OC (pcs)')
  if (row.id && !row.updatedAt) missing.push('更新版本')
  return [...new Set(missing)]
}

export interface DeletedFactoryOcVersion {
  id: number
  expectedUpdatedAt: string
  factoryCode?: string
  month?: string
}

function toPayload(row: EditableFactoryOcRow): FactoryCapacityPayload {
  const { id: _id, ...payload } = toFactoryCapacityBatchItem(row)
  return payload
}

export function buildFactoryCapacityBatchRequest(
  changedRows: EditableFactoryOcRow[],
  deletedRows: DeletedFactoryOcVersion[],
): BatchRequest<FactoryCapacityPayload> {
  return {
    creates: changedRows
      .filter((row) => !row.id)
      .map((row) => ({ values: toPayload(row) })),
    updates: changedRows
      .filter((row): row is EditableFactoryOcRow & { id: number } => Boolean(row.id))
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

export type FactoryCapacityBatchMode = 'set' | 'increase' | 'decrease'

export function applyFactoryCapacityBatch(
  rows: EditableFactoryOcRow[],
  selectedKeys: ReadonlySet<string>,
  mode: FactoryCapacityBatchMode,
  amount: number,
): EditableFactoryOcRow[] {
  return rows.map((row) => {
    if (!selectedKeys.has(row.key)) return row
    if (mode === 'set') return { ...row, capacity: amount, dirty: true }
    if (!Number.isFinite(amount) || amount < 0) return row
    if (row.capacity === null || !Number.isFinite(row.capacity)) return row
    const direction = mode === 'increase' ? 1 : -1
    return {
      ...row,
      capacity: Math.max(0, row.capacity + direction * amount),
      dirty: true,
    }
  })
}

export interface FactoryOcGenerationResult {
  rows: EditableFactoryOcRow[]
  skippedCount: number
}

export function generateFactoryOcRows(
  factories: FactoryDirectoryRecord[],
  selectedFactoryCodes: string[],
  startMonth: string,
  endMonth: string,
  reservedKeys: ReadonlySet<string>,
): FactoryOcGenerationResult {
  const months = enumerateMonths(startMonth, endMonth)
  const selectedCodes = new Set(selectedFactoryCodes.map((code) => code.trim().toUpperCase()))
  const rows: EditableFactoryOcRow[] = []
  let skippedCount = 0

  factories
    .filter((factory) => factory.is_active !== false && selectedCodes.has(factory.factory_code.trim().toUpperCase()))
    .forEach((factory) => {
      months.forEach((month) => {
        const code = factory.factory_code.trim().toUpperCase()
        const key = `${code}/${month}`
        if (reservedKeys.has(key)) {
          skippedCount += 1
          return
        }
        rows.push({
          ...createEmptyFactoryOcRow(),
          factoryCode: code,
          factoryName: factory.factory_name,
          month,
        })
      })
    })
  return { rows, skippedCount }
}

function enumerateMonths(startMonth: string, endMonth: string): string[] {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(startMonth) || !/^\d{4}-(0[1-9]|1[0-2])$/.test(endMonth)) {
    return []
  }
  const [startYear, startValue] = startMonth.split('-').map(Number)
  const [endYear, endValue] = endMonth.split('-').map(Number)
  const startIndex = startYear * 12 + startValue - 1
  const endIndex = endYear * 12 + endValue - 1
  if (startIndex > endIndex || endIndex - startIndex > 59) return []
  return Array.from({ length: endIndex - startIndex + 1 }, (_, offset) => {
    const index = startIndex + offset
    return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, '0')}`
  })
}

export function serializeFactoryOcRows(rows: EditableFactoryOcRow[]): string {
  const values = rows.map((row) => [row.factoryCode, row.factoryName, row.month, row.capacity ?? ''])
  return [clipboardHeaders, ...values]
    .map((cells) => cells.map((cell) => String(cell).replace(/[\t\r\n]+/g, ' ')).join('\t'))
    .join('\n')
}

export function parseFactoryOcClipboard(
  text: string,
  factories: FactoryDirectoryRecord[],
): EditableFactoryOcRow[] {
  const lines = text.replace(/\r\n?/g, '\n').split('\n').filter((line) => line.trim())
  if (!lines.length) return []
  const values = lines.map((line) => line.split('\t'))
  if (looksLikeHeader(values[0] || [])) values.shift()
  const factoryMap = new Map(
    factories.map((factory) => [factory.factory_code.trim().toUpperCase(), factory.factory_name]),
  )

  return values.map((cells) => {
    const row = createEmptyFactoryOcRow()
    row.factoryCode = String(cells[0] || '').trim().toUpperCase()
    row.factoryName = factoryMap.get(row.factoryCode) || String(cells[1] || '').trim()
    row.month = normalizeMonth(String(cells[2] || '').trim())
    row.capacity = normalizeQuantity(String(cells[3] || ''))
    return row
  })
}

function looksLikeHeader(cells: string[]): boolean {
  const normalized = cells.map((cell) => cell.trim().toLowerCase())
  return normalized.some((cell) => cell === 'factory code' || cell === 'factory_code')
    && normalized.some((cell) => cell === 'month' || cell === 'capacity month')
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
