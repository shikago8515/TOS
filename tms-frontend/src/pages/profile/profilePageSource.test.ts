import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const pageSource = readFileSync(fileURLToPath(new URL('./ProfilePage.vue', import.meta.url)), 'utf8')
const securitySource = readFileSync(
  fileURLToPath(new URL('./components/ProfileSecurityPanel.vue', import.meta.url)),
  'utf8',
)
const activitySource = readFileSync(
  fileURLToPath(new URL('./components/ProfileActivityPanel.vue', import.meta.url)),
  'utf8',
)
const summarySource = readFileSync(
  fileURLToPath(new URL('./components/ProfileSummaryCard.vue', import.meta.url)),
  'utf8',
)
const avatarSource = readFileSync(
  fileURLToPath(new URL('../../features/avatar/UserAvatar.vue', import.meta.url)),
  'utf8',
)
const overviewSource = readFileSync(
  fileURLToPath(new URL('./components/ProfileOverviewPanel.vue', import.meta.url)),
  'utf8',
)
const passwordDrawerSource = readFileSync(
  fileURLToPath(new URL('./components/ProfilePasswordDrawer.vue', import.meta.url)),
  'utf8',
)
const factoryNotificationSource = readFileSync(
  fileURLToPath(new URL('./components/ProfileFactoryNotificationPanel.vue', import.meta.url)),
  'utf8',
)

describe('ProfilePage source boundaries', () => {
  it('uses the reference profile layout with a main account column and security timeline', () => {
    expect(pageSource).toContain('ProfileSummaryCard')
    expect(pageSource).toContain('ProfileOverviewPanel')
    expect(pageSource).toContain('ProfileSecurityPanel')
    expect(pageSource).toContain('ProfileActivityPanel')
    expect(pageSource).toContain('profile-page__layout')
    expect(pageSource).toContain('profile-page__main')
    expect(pageSource).toContain('grid-template-columns: minmax(560px, 1fr)')
    expect(pageSource).toContain('width: 100%')
    expect(pageSource).not.toContain('ElTabs')
    expect(pageSource).not.toContain('ProfilePreferencesPanel')
    expect(summarySource).toContain('profile-summary__avatar')
    expect(summarySource).toContain('class="profile-summary__avatar"')
    expect(summarySource).toContain('width: 112px')
    expect(summarySource).not.toContain('profile-summary__card')
    expect(pageSource).not.toContain('ProfileAvatarDialog')
    expect(summarySource).toContain('type="file"')
    expect(summarySource).toContain("emit('avatarSelected', file)")
  })

  it('fits the desktop profile inside the available child-page height', () => {
    expect(pageSource).toContain('padding: 22px 34px 18px')
    expect(pageSource).toContain('overflow: hidden')
    expect(pageSource).toContain('overflow-y: auto')
    expect(pageSource).toContain('scrollbar-gutter: stable')
    expect(pageSource).not.toContain('profile-page__alert')
    expect(summarySource).not.toContain('profile-summary__avatar-link')
  })

  it('clips avatar media independently and anchors the online badge to the circle', () => {
    expect(avatarSource).toContain('class="user-avatar__surface"')
    expect(avatarSource).toContain('overflow: hidden')
    expect(avatarSource).toContain('right: calc(var(--user-avatar-size) * 0.025)')
    expect(avatarSource).toContain('object-position: 50% 50%')
  })

  it('keeps language switching inside the profile and removes the timezone row', () => {
    expect(overviewSource).toContain('@command="selectLanguage"')
    expect(overviewSource).toContain('globalStore.setGlobalState')
    expect(overviewSource).not.toContain("router.push('/settings')")
    expect(overviewSource).not.toContain('时区')
    expect(overviewSource).not.toContain('Clock')
  })

  it('keeps the page lightweight and leaves security actions functional', () => {
    expect(pageSource).not.toMatch(/<img\b/i)
    expect(securitySource).toContain('changePassword')
    expect(securitySource).toContain('ElDrawer')
    expect(securitySource).toContain("emit('revokeSession'")
    expect(securitySource).toContain("emit('revokeOthers'")
    expect(passwordDrawerSource).toContain('邮箱验证码')
    expect(passwordDrawerSource).toContain('requestPasswordCode')
  })

  it('renders security actions as full-width reference rows', () => {
    expect(securitySource).toContain('class="security-actions"')
    expect(securitySource).toContain('<strong>登录设备与会话</strong>')
    expect(securitySource).toContain('查看和管理当前登录设备及活动会话')
    expect(securitySource).not.toContain('<strong>登录设备</strong>')
    expect(securitySource).not.toContain('<strong>会话管理</strong>')
    expect(securitySource.match(/@click="sessionsOpen = true"/g)).toHaveLength(1)
    expect(securitySource).toContain('grid-template-columns: 25px minmax(0, 1fr) 18px')
    expect(securitySource).toContain('width: 100%')
    expect(securitySource).toContain('border-bottom: 1px solid')
    expect(securitySource).toContain('border-radius: 0')
    expect(securitySource).toContain('background: transparent')
    expect(securitySource).toContain('box-shadow: none')
    expect(securitySource).toContain('display: block')
  })

  it('renders factory notifications with the same quiet row language as the profile sections', () => {
    expect(factoryNotificationSource).toContain('grid-template-columns: 25px minmax(0, 1fr) auto')
    expect(factoryNotificationSource).toContain('var(--el-border-color-lighter)')
    expect(factoryNotificationSource).toContain('var(--el-color-primary)')
    expect(factoryNotificationSource).toContain('设置已同步')
    expect(factoryNotificationSource).toContain('关注工厂上传群组文件时发送邮件提醒')
    expect(factoryNotificationSource).not.toContain('同步到企业邮箱')
    expect(factoryNotificationSource).not.toContain('factory-notification-panel__count')
    expect(factoryNotificationSource).not.toContain('#002fa7')
  })

  it('keeps long security activity inside the available viewport', () => {
    expect(pageSource).toContain('height: 100%')
    expect(activitySource).toContain('height: 100%')
    expect(activitySource).toContain('overflow-y: auto')
    expect(activitySource).toContain('overscroll-behavior: contain')
    expect(activitySource).toContain('const collapsedCount = 6')
    expect(activitySource).toContain('查看全部活动')
  })

  it('renders the reference activity timeline without nested cards', () => {
    expect(activitySource).toContain("class=\"activity-list\"")
    expect(activitySource).toContain("'is-expanded': showAll")
    expect(activitySource).toContain('border-left: 1px solid')
    expect(activitySource).toContain('border-radius: 0')
    expect(activitySource).toContain('background: transparent')
    expect(activitySource).toContain('box-shadow: none')
    expect(activitySource).not.toContain('var(--el-fill-color-light)')
  })
})
