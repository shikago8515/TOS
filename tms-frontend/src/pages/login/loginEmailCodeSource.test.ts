import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

const formSource = readFileSync(new URL('./components/LoginForm.vue', import.meta.url), 'utf8')
const apiSource = readFileSync(new URL('../../features/auth/authApi.ts', import.meta.url), 'utf8')

describe('email-code login source boundary', () => {
  it('keeps email-code login as a real auth mode with an isolated backend contract', () => {
    expect(formSource).toContain("loginMethod === 'emailCode'")
    expect(formSource).toContain('<EmailCodeField')
    expect(formSource).toContain('requestEmailLoginCode')
    expect(formSource).toContain("method: 'emailCode'")
    expect(apiSource).toContain("path: emailCodeLogin ? '/api/v1/auth/email-login' : '/api/v1/auth/login'")
    expect(apiSource).toContain("path: '/api/v1/auth/email-login/code'")
    expect(apiSource).not.toMatch(/email-login[\s\S]{0,200}password-reset\/code/)
  })
})
