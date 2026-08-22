const LOWERCASE = 'abcdefghijkmnopqrstuvwxyz'
const UPPERCASE = 'ABCDEFGHJKLMNPQRSTUVWXYZ'
const NUMBERS = '23456789'
const SYMBOLS = '!@#$%*-_+'
const ALL = `${LOWERCASE}${UPPERCASE}${NUMBERS}${SYMBOLS}`
export const TEMPORARY_PASSWORD_MIN_LENGTH = 12

export function generateTemporaryPassword(length = 16): string {
  const safeLength = Math.max(TEMPORARY_PASSWORD_MIN_LENGTH, Math.min(128, Math.trunc(length)))
  const required = [
    pick(LOWERCASE),
    pick(UPPERCASE),
    pick(NUMBERS),
    pick(SYMBOLS),
  ]
  while (required.length < safeLength) required.push(pick(ALL))

  for (let index = required.length - 1; index > 0; index -= 1) {
    const swapIndex = secureRandomIndex(index + 1)
    ;[required[index], required[swapIndex]] = [required[swapIndex], required[index]]
  }
  return required.join('')
}

export function isValidTemporaryPassword(value: string): boolean {
  if (value.length < 12 || value.length > 128) return false
  const categories = [
    /[a-z]/.test(value),
    /[A-Z]/.test(value),
    /\d/.test(value),
    /[^\p{L}\p{N}]/u.test(value),
  ].filter(Boolean).length
  return categories >= 3
}

function pick(characters: string): string {
  return characters[secureRandomIndex(characters.length)]
}

function secureRandomIndex(upperBound: number): number {
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const values = new Uint32Array(1)
    crypto.getRandomValues(values)
    return values[0] % upperBound
  }
  return Math.floor(Math.random() * upperBound)
}
