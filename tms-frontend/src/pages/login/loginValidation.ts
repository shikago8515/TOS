export function isValidEnterpriseUsername(value: string): boolean {
  const normalized = value.trim()
  return normalized.length >= 2 && normalized.length <= 64
}

export function isStrongEnoughPassword(value: string): boolean {
  if (value.length < 12 || value.length > 128) return false
  const categories = [
    /[a-z]/.test(value),
    /[A-Z]/.test(value),
    /\d/.test(value),
    /[^\p{L}\p{N}]/u.test(value),
  ].filter(Boolean).length
  return categories >= 3
}

export function passwordsMatch(password: string, confirmation: string): boolean {
  return Boolean(confirmation) && password === confirmation
}

export { isValidEmail } from '../../shared/validation/emailValidation'

export function isValidEmailCode(value: string): boolean {
  return /^\d{4,12}$/.test(value.trim())
}
