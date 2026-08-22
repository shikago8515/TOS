import { describe, expect, it } from 'vitest'

import {
  isStrongEnoughPassword,
  isValidEmail,
  isValidEmailCode,
  isValidEnterpriseUsername,
  passwordsMatch,
} from './loginValidation'

describe('loginValidation', () => {
  it('validates trimmed enterprise usernames between 2 and 64 characters', () => {
    expect(isValidEnterpriseUsername('  ab  ')).toBe(true)
    expect(isValidEnterpriseUsername('a')).toBe(false)
    expect(isValidEnterpriseUsername('x'.repeat(64))).toBe(true)
    expect(isValidEnterpriseUsername('x'.repeat(65))).toBe(false)
  })

  it('enforces the 12 to 128 character password boundary', () => {
    expect(isStrongEnoughPassword('x'.repeat(11))).toBe(false)
    expect(isStrongEnoughPassword('Abcdefghij12')).toBe(true)
    expect(isStrongEnoughPassword('A1!'.padEnd(128, 'a'))).toBe(true)
    expect(isStrongEnoughPassword('A1!'.padEnd(129, 'a'))).toBe(false)
    expect(isStrongEnoughPassword('onlylowercase')).toBe(false)
  })

  it('requires a non-empty exact password confirmation', () => {
    expect(passwordsMatch('password-value', 'password-value')).toBe(true)
    expect(passwordsMatch('password-value', '')).toBe(false)
    expect(passwordsMatch('password-value', 'Password-value')).toBe(false)
  })

  it('validates normalized enterprise email addresses and their maximum length', () => {
    expect(isValidEmail('  user@example.test  ')).toBe(true)
    expect(isValidEmail('user example.test')).toBe(false)
    expect(isValidEmail('user@example')).toBe(false)
    expect(isValidEmail(`${'a'.repeat(244)}@example.test`)).toBe(false)
  })

  it('accepts only trimmed 4 to 12 digit email verification codes', () => {
    expect(isValidEmailCode('1234')).toBe(true)
    expect(isValidEmailCode(' 123456 ')).toBe(true)
    expect(isValidEmailCode('123456789012')).toBe(true)
    expect(isValidEmailCode('123')).toBe(false)
    expect(isValidEmailCode('1234567890123')).toBe(false)
    expect(isValidEmailCode('12345a')).toBe(false)
  })
})
