import type { QuantityValue } from '../../features/oc/ocFormatters'
import type { OcDetailRow, OcSummaryRow } from '../../features/oc/ocTypes'

export type OcSummaryDisplayRowKind = 'factory' | 'selected-total'

export interface OcSummaryDisplayRow {
  kind: OcSummaryDisplayRowKind
  groupKey: string
  factoryLabel: string
  month: string
  capacity_value: QuantityValue
  existing_order_quantity: QuantityValue
  planned_total_order: QuantityValue
  oc_available: QuantityValue
}

function factoryLabel(row: Pick<OcDetailRow, 'factory_code' | 'factory_name'>): string {
  return [row.factory_code, row.factory_name].filter((value) => value.trim()).join(' - ')
}

function metrics(
  row: Pick<
    OcDetailRow,
    | 'month'
    | 'capacity_value'
    | 'existing_order_quantity'
    | 'planned_total_order'
    | 'oc_available'
  >,
): Pick<
  OcSummaryDisplayRow,
  | 'month'
  | 'capacity_value'
  | 'existing_order_quantity'
  | 'planned_total_order'
  | 'oc_available'
> {
  return {
    month: row.month,
    capacity_value: row.capacity_value,
    existing_order_quantity: row.existing_order_quantity,
    planned_total_order: row.planned_total_order,
    oc_available: row.oc_available,
  }
}

export function buildOcSummaryDisplayRows(
  details: readonly OcDetailRow[],
  totals: readonly OcSummaryRow[],
  selectedFactoryCodes: readonly string[],
): OcSummaryDisplayRow[] {
  const selected = new Set(
    selectedFactoryCodes.map((code) => code.trim().toLocaleUpperCase()).filter(Boolean),
  )
  if (selected.size === 0) return []

  const factoryRows = details
    .filter((row) => selected.has(row.factory_code.toLocaleUpperCase()))
    .slice()
    .sort((left, right) => left.factory_code.localeCompare(right.factory_code)
      || left.month.localeCompare(right.month))
    .map((row): OcSummaryDisplayRow => ({
      kind: 'factory',
      groupKey: `factory:${row.factory_code.toLocaleUpperCase()}`,
      factoryLabel: factoryLabel(row),
      ...metrics(row),
    }))

  if (selected.size < 2) return factoryRows
  const totalRows = totals
    .slice()
    .sort((left, right) => left.month.localeCompare(right.month))
    .map((row): OcSummaryDisplayRow => ({
      kind: 'selected-total',
      groupKey: 'selected-total',
      factoryLabel: '所选工厂合计',
      ...metrics(row),
    }))
  return [...factoryRows, ...totalRows]
}

export function filterOcSummaryDisplayRows(
  rows: readonly OcSummaryDisplayRow[],
  search: string,
): OcSummaryDisplayRow[] {
  const term = search.trim().toLocaleLowerCase()
  if (!term) return [...rows]
  return rows.filter((row) => `${row.factoryLabel} ${row.month}`.toLocaleLowerCase().includes(term))
}

export function getSummaryFactorySpan(
  rows: readonly OcSummaryDisplayRow[],
  rowIndex: number,
  columnIndex: number,
): [number, number] {
  if (columnIndex !== 0) return [1, 1]
  const groupKey = rows[rowIndex]?.groupKey
  if (!groupKey) return [1, 1]
  if (rows[rowIndex - 1]?.groupKey === groupKey) return [0, 0]

  let rowspan = 1
  while (rows[rowIndex + rowspan]?.groupKey === groupKey) rowspan += 1
  return [rowspan, 1]
}
