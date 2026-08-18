import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const source = readFileSync(
  new URL('./components/PasswordChangeForm.vue', import.meta.url),
  'utf8',
)

describe('first-login password form layout', () => {
  it('keeps all password fields and actions on one aligned vertical axis', () => {
    expect(source).toContain('grid-template-columns: minmax(0, 1fr)')
    expect(source).not.toContain('grid-template-columns: repeat(2')
    expect(source).toMatch(/\.password-form__submit\s*\{[\s\S]*?width:\s*100%/)
    expect(source).toMatch(/\.password-form__logout\s*\{[\s\S]*?display:\s*block;[\s\S]*?margin:\s*12px auto 0/)
    expect(source.indexOf('password-form__logout')).toBeGreaterThan(source.indexOf('password-form__submit'))
    expect(source).not.toContain('<Right />')
    expect(source).not.toContain('Lock, Right')
  })
})
