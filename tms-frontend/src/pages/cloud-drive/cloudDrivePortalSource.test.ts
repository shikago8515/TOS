import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

const appSource = readFileSync(new URL('../../App.vue', import.meta.url), 'utf8')
const pageSource = readFileSync(new URL('./CloudDrivePage.vue', import.meta.url), 'utf8')
const cardSource = readFileSync(new URL('./components/CloudDriveLaunchCard.vue', import.meta.url), 'utf8')
const profileMenuSource = readFileSync(new URL('../../layout/UserProfileMenu.vue', import.meta.url), 'utf8')
const profilePageSource = readFileSync(new URL('../profile/ProfilePage.vue', import.meta.url), 'utf8')
const routerSource = readFileSync(new URL('../../app/router.ts', import.meta.url), 'utf8')

describe('factory cloud drive portal', () => {
  it('uses a standalone portal only for cloud-only accounts', () => {
    expect(appSource).toContain('isCloudLayout && authStore.isAuthenticated')
    expect(appSource).toContain('shouldUseStandaloneCloudLayout(route, authStore.isCloudOnly)')
    expect(pageSource).toContain('v-if="authStore.isCloudOnly"')
    expect(routerSource).toMatch(/path: '\/cloud-drive',[\s\S]*layout: 'cloud'/)
  })

  it('shows a focused factory identity portal instead of another workspace navigation', () => {
    expect(pageSource).toContain('<LoginBrandIdentity />')
    expect(pageSource).toContain('<UserProfileMenu />')
    expect(pageSource).toContain("t('cloudDrive.portalTitle')")
    expect(pageSource).toContain(':tenant-name="authStore.tenantName"')
    expect(pageSource).toContain(':display-name="authStore.displayName"')
    expect(pageSource).not.toContain('<WorkspaceSidebar')
    expect(pageSource).not.toContain('<WorkspaceHeader')
    expect(pageSource).not.toContain('factory-cloud-portal__logout')
    expect(pageSource).not.toContain("t('cloudDrive.portalKicker')")
  })

  it('communicates safe new-tab access, retry, and opened state inside the access pass', () => {
    expect(cardSource).toContain("t('cloudDrive.newTabHint')")
    expect(cardSource).toContain("t('cloudDrive.openAgain')")
    expect(cardSource).toContain('v-if="errorMessage"')
    expect(cardSource).toContain("emit('retry')")
    expect(cardSource).toContain('cloud-access-pass__heading-row')
    expect(cardSource).not.toContain('cloud-access-pass__security')
    expect(cardSource).not.toContain('IDENTITY VERIFIED')
  })

  it('reuses the business profile menu and opens the existing editable personal profile', () => {
    expect(profileMenuSource).toContain('PERSONAL_PROFILE_ROUTE_NAME')
    expect(profileMenuSource).toContain('requestProfilePasswordForm()')
    expect(profileMenuSource).toContain('<UserAvatar')
    expect(profilePageSource).toContain('@avatar-selected="handleSaveAvatar"')
    expect(profilePageSource).toContain('@edit="editDialogOpen = true"')
    expect(profilePageSource).toContain('<ProfileDisplayNameDialog')
  })
})
