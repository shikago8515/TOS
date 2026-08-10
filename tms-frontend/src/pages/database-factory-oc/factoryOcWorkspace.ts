import type {
  FactoryCapacityBatchItem,
  FactoryCapacityRecord,
  FactoryDirectoryRecord,
} from '../../features/oc/ocTypes'
import { parseQuantity } from '../../features/oc/ocFormatters'

export interface EditableFactoryOcRow {
  key: string
  id?: number
  factoryCode: string
  factoryName: string
  month: string
  capacity: number | null
  dirty: boolean
  isNew: boolean
}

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

export function toEditableFactoryOcRow(record: FactoryCapacityRecord): EditableFactoryOcRow {
  return {
    key: `record-${record.id}`,
    id: record.id,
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

export function validateFactoryOcRow(row: EditableFactoryOcRow): string[] {
  const missing: string[] = []
  if (!row.factoryCode.trim()) missing.push('Factory Code')
  if (!row.factoryName.trim()) missing.push('Factory')
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(row.month.trim())) missing.push('Month')
  if (row.capacity === null || !Number.isFinite(row.capacity) || row.capacity < 0) missing.push('OC (pcs)')
  return missing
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
