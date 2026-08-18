import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

const profilePageSource = readFileSync(
  fileURLToPath(new URL('./ProfilePage.vue', import.meta.url)),
  'utf8',
)
const securityPanelSource = readFileSync(
  fileURLToPath(new URL('./components/ProfileSecurityPanel.vue', import.meta.url)),
  'utf8',
)
const passwordDrawerSource = readFileSync(
  fileURLToPath(new URL('./components/ProfilePasswordDrawer.vue', import.meta.url)),
  'utf8',
)
const profilePageModelSource = readFileSync(
  fileURLToPath(new URL('./composables/useProfilePage.ts', import.meta.url)),
  'utf8',
)
const appShellSource = readFileSync(
  fileURLToPath(new URL('../../layout/AppShell.vue', import.meta.url)),
  'utf8',
)
const profileMenuSource = readFileSync(
  fileURLToPath(new URL('../../layout/UserProfileMenu.vue', import.meta.url)),
  'utf8',
)

describe('Profile password form switch', () => {
  it('opens account security inside the personal profile instead of the login layout', () => {
    expect(appShellSource).toContain('<UserProfileMenu />')
    expect(profileMenuSource).toContain('@click="openAccountSecurity"')
    expect(profileMenuSource).toContain('requestProfilePasswordForm()')
    expect(profileMenuSource).toContain("name: PERSONAL_PROFILE_ROUTE_NAME")
    expect(profileMenuSource).not.toContain("query: { panel: 'password' }")
    expect(profileMenuSource).not.toContain("router.push('/change-password')")
  })

  it('opens password management in a profile drawer', () => {
    expect(profilePageSource).toContain(':password-form-request="passwordFormRequest"')
    expect(profilePageSource).toContain(':change-password="changePassword"')
    expect(profilePageSource).toContain(':request-password-code="requestPasswordCode"')
    expect(securityPanelSource).toContain('ProfilePasswordDrawer')
    expect(securityPanelSource).toContain('passwordDrawerOpen')
    expect(securityPanelSource).not.toContain('password-form-switch')
    expect(passwordDrawerSource).toContain('class="profile-password-drawer"')
    expect(passwordDrawerSource).toContain('EmailCodeField')
    expect(passwordDrawerSource).toContain('props.requestPasswordCode()')
    expect(profilePageModelSource).toContain('if (!response.accepted)')
    expect(passwordDrawerSource).toContain('验证码发送请求已受理，请检查验证邮箱。')
    expect(passwordDrawerSource).not.toContain('验证码已发送，请检查验证邮箱。')
    expect(passwordDrawerSource).toContain('form.verificationCode')
    expect(passwordDrawerSource).toContain('props.changePassword(')
    expect(securityPanelSource).not.toContain("$emit('open-password')")
  })
})
