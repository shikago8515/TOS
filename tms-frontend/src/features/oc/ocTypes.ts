import type { QuantityValue } from './ocFormatters'

export interface AllStyleRecord {
  id: number
  pack: string
  season: string
  working_number: string
  factory_code: string
  factory_name: string
  merch: string
  fc_month: string
  fc_quantity: QuantityValue
  source_system?: string
  updated_by?: string
  updated_at?: string
}

export type AllStylePayload = Omit<
  AllStyleRecord,
  'id' | 'source_system' | 'updated_by' | 'updated_at'
>

export interface FactoryCapacityRecord {
  id: number
  factory_code: string
  factory_name: string
  capacity_month: string
  capacity_value: QuantityValue
  source_system?: string
  updated_by?: string
  updated_at?: string
}

export type FactoryCapacityPayload = Omit<
  FactoryCapacityRecord,
  'id' | 'source_system' | 'updated_by' | 'updated_at'
>

export interface PagedResponse<T> {
  items: T[]
  total: number
  page: number
  page_size: number
}

export interface ImportResult {
  batch_id: string
  imported_count: number
  duplicate: boolean
}

export interface OcFactoryOption {
  factory_code: string
  factory_name: string
}

export interface OcFiltersResponse {
  year: number
  factories: OcFactoryOption[]
  packs: string[]
}

export interface OcPackMetrics {
  forecast_quantity: QuantityValue
  existing_quantity: QuantityValue
  planned_quantity: QuantityValue
  status: 'Y' | 'N'
  status_source: 'calculated' | 'manual'
}

export interface OcDetailRow {
  factory_code: string
  factory_name: string
  month: string
  capacity_value: QuantityValue
  existing_order_quantity: QuantityValue
  planned_total_order: QuantityValue
  oc_available: QuantityValue
  packs: Record<string, OcPackMetrics>
}

export interface OcSummaryRow {
  month: string
  factory_count: number
  capacity_value: QuantityValue
  existing_order_quantity: QuantityValue
  planned_total_order: QuantityValue
  oc_available: QuantityValue
}

export interface OcWarning {
  code: 'missing_capacity' | 'ambiguous_working_number' | 'unmatched_working_number' | string
  count?: number
  examples?: string[]
  factory_code?: string
  month?: string
}

export interface OcMatrixResponse {
  year: number
  packs: string[]
  details: OcDetailRow[]
  summary: OcSummaryRow[]
  warnings: OcWarning[]
}

export interface OcQuery {
  year: number
  factoryCodes: string[]
  packs: string[]
}

export interface StatusOverridePayload {
  factory_code: string
  order_month: string
  pack: string
  status: 'Y' | 'N'
}
