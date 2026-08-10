const pcsFormatter = new Intl.NumberFormat('en-US', {
  maximumFractionDigits: 2,
})

export function formatPcsInput(value: string): string {
  if (!value) return ''
  const parsed = Number(value.replace(/,/g, ''))
  return Number.isFinite(parsed) ? pcsFormatter.format(parsed) : value
}

export function parsePcsInput(value: string): string {
  return value.replace(/,/g, '')
}
