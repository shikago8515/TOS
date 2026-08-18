export interface GeneratedFactoryMonthRow {
  factory_code: string
  capacity_month: string
  capacity_value: null
}

export interface FactoryMonthGenerationResult {
  rows: GeneratedFactoryMonthRow[]
  conflicts: string[]
}

interface ParsedMonth {
  year: number
  month: number
}

function parseMonth(value: string): ParsedMonth {
  const match = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(value)
  if (!match) throw new RangeError('月份格式必须为 YYYY-MM。')
  return { year: Number(match[1]), month: Number(match[2]) }
}

function monthIndex(value: ParsedMonth): number {
  return value.year * 12 + value.month - 1
}

function formatMonth(index: number): string {
  const year = Math.floor(index / 12)
  const month = index % 12 + 1
  return `${year}-${String(month).padStart(2, '0')}`
}

export function generateFactoryMonthRows(
  factoryCodes: string[],
  startMonth: string,
  endMonth: string,
  existingKeys: ReadonlySet<string>,
): FactoryMonthGenerationResult {
  const start = monthIndex(parseMonth(startMonth))
  const end = monthIndex(parseMonth(endMonth))
  if (end < start) throw new RangeError('结束月份不能早于开始月份。')

  const factories = [...new Set(factoryCodes.map((code) => code.trim().toUpperCase()).filter(Boolean))]
    .sort((left, right) => left.localeCompare(right, 'en'))
  const normalizedExistingKeys = new Set([...existingKeys].map((key) => key.toUpperCase()))
  const rows: GeneratedFactoryMonthRow[] = []
  const conflicts: string[] = []

  for (const factoryCode of factories) {
    for (let index = start; index <= end; index += 1) {
      const capacityMonth = formatMonth(index)
      const key = `${factoryCode}/${capacityMonth}`
      if (normalizedExistingKeys.has(key)) {
        conflicts.push(key)
      } else {
        rows.push({
          factory_code: factoryCode,
          capacity_month: capacityMonth,
          capacity_value: null,
        })
      }
    }
  }

  return { rows, conflicts }
}
