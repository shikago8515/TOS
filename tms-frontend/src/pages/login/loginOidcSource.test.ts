import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const formSource = readFileSync(new URL('./components/LoginForm.vue', import.meta.url), 'utf8')
const pageSource = readFileSync(new URL('./LoginPage.vue', import.meta.url), 'utf8')

describe('enterprise OIDC login source', () => {
  it('shows the configured provider only when the capability is enabled', () => {
    expect(formSource).toContain('v-if="oidcEnabled"')
    expect(formSource).toContain("t('auth.enterpriseLogin', { provider: oidcProviderLabel })")
    expect(formSource).toContain("emit('enterprise-login')")
  })

  it('navigates through the constrained identity-service path and clears the logout barrier first', () => {
    expect(pageSource).toContain('authStore.prepareEnterpriseOidcLogin()')
    expect(pageSource).toContain('buildEnterpriseOidcAuthorizationUrl(')
    expect(pageSource).not.toContain('login.microsoftonline.com')
  })
})
