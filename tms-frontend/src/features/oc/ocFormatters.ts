export type QuantityValue = string | number | null | undefined

const quantityFormatter = new Intl.NumberFormat('en-US', {
  minimumFractionDigits: 0,
  maximumFractionDigits: 3,
})

export function parseQuantity(value: QuantityValue): number | null {
  if (value === null || value === undefined || value === '') {
    return null
  }
  const parsed = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

export function formatQuantityInK(value: QuantityValue): string {
  const parsed = parseQuantity(value)
  return parsed === null ? '—' : quantityFormatter.format(parsed / 1000)
}

export function defaultPacksForYear(year: number): string[] {
  return defaultSeasonsForYear(year)
}

export function defaultSeasonsForYear(year: number): string[] {
  const current = String(year % 100).padStart(2, '0')
  const following = String((year + 1) % 100).padStart(2, '0')
  return [`SS${current}`, `FW${current}`, `SS${following}`]
}

export function formatFactories(
  factories: readonly { factory_code: string; factory_name: string }[],
): string {
  return factories
    .map((factory) => `${factory.factory_code} - ${factory.factory_name}`)
    .join(', ')
}
