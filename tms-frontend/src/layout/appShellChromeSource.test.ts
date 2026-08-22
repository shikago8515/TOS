import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

const shellSource = readFileSync(new URL('./AppShell.vue', import.meta.url), 'utf8')
const profileMenuSource = readFileSync(new URL('./UserProfileMenu.vue', import.meta.url), 'utf8')
const shellModelSource = readFileSync(new URL('./useAppShellModel.ts', import.meta.url), 'utf8')
const headerSource = readFileSync(new URL('./WorkspaceHeader.vue', import.meta.url), 'utf8')
const sidebarSource = readFileSync(new URL('./WorkspaceSidebar.vue', import.meta.url), 'utf8')
const sidebarResizeSource = readFileSync(new URL('./useWorkspaceSidebarResize.ts', import.meta.url), 'utf8')

describe('App shell chrome', () => {
  it('does not render or compute the removed calendar date pill', () => {
    expect(shellSource).not.toContain('{{ displayDate }}')
    expect(shellModelSource).not.toContain('const displayDate')
  })

  it('keeps personal actions in the profile menu and limits the business sidebar to business tools', () => {
    expect(shellSource).toContain('<UserProfileMenu />')
    expect(profileMenuSource).toContain("text('个人主页')")
    expect(profileMenuSource).toContain("text('账号与安全')")
    expect(profileMenuSource).toContain("text('系统设置')")
    expect(profileMenuSource).toContain('requestProfilePasswordForm()')
    expect(shellSource).not.toContain('@click="openDownloadCenterPage"')
    expect(shellSource).not.toContain('@click="openReleaseUpdatesPage"')
    expect(sidebarSource).toContain('to="/download-center"')
    expect(sidebarSource).not.toContain('to="/release-updates"')
    expect(sidebarSource).not.toContain("text('版本更新记录')")
    expect(sidebarSource).not.toContain("text('个人主页')")
    expect(sidebarSource).not.toContain("emit('open-profile')")
    expect(shellModelSource).not.toContain("id: 'access:personal-profile'")
    expect(sidebarSource).toContain('to="/admin"')
  })

  it('keeps desktop sidebar resizing wired through the componentized shell', () => {
    expect(shellSource).toContain('#resize-handle')
    expect(shellSource).toContain('@pointerdown="startSidebarResize"')
    expect(shellSource).toContain("'sidebar-resizing': isSidebarResizing")
    expect(sidebarSource).toContain('<slot name="resize-handle" />')
    expect(sidebarSource).toContain('width: var(--sidebar-width, 256px)')
    expect(sidebarResizeSource).toContain('tos.app-shell.sidebar-width')
    expect(sidebarResizeSource).toContain("event.key === 'ArrowRight'")
  })

  it('keeps the business brand treatment aligned with the admin control plane', () => {
    expect(sidebarSource).toContain('<small>WORKSTATION</small>')
    expect(sidebarSource).toContain('height: 72px')
    expect(sidebarSource).toContain('width: 42px')
    expect(sidebarSource).toContain('background: linear-gradient(145deg, #0a8c87, #176fc6)')
    expect(sidebarSource).toContain('box-shadow: 0 9px 20px rgba(10, 140, 135, 0.22)')
    expect(sidebarSource).toContain('font-size: 20px')
    expect(headerSource).toContain('height: 72px')
  })

  it('uses the isolated personal notification center instead of routing the topbar button to profile', () => {
    expect(shellSource).toContain('<PersonalNotificationCenter')
    expect(shellSource).toContain('v-if="authStore.canUsePortal || authStore.canOpenCloudDrive"')
    expect(shellSource).toContain(`:key="authStore.user?.id || 'anonymous'"`)
    expect(shellSource).toContain('@navigate="navigateWorkspacePath"')
    expect(shellSource).not.toMatch(/aria-label="[^"]*个人信息通知[^"]*"[\s\S]{0,180}@click="openPersonalProfilePage"/)
  })

  it('opens the shared drive as an external action without routing the current TOS page', () => {
    expect(sidebarSource).toContain("@click=\"emit('navigate', '/cloud-drive')\"")
    expect(sidebarSource).not.toContain('to="/cloud-drive"')
    expect(sidebarSource).toContain(':disabled="cloudDriveOpening"')
    expect(shellModelSource).toContain("import { launchCloudDriveSso } from '../features/cloud-drive/cloudDriveApi'")
    expect(shellModelSource).toContain("if (path === '/cloud-drive')")
    expect(shellModelSource).toContain('await launchCloudDriveSso()')
  })

  it('keeps the top-right identity in a non-overlapping three-column layout', () => {
    expect(profileMenuSource).toContain('grid-template-columns: 38px minmax(0, 1fr) 14px')
    expect(profileMenuSource).toContain('width: 184px')
    expect(profileMenuSource).not.toContain('profile-menu-summary')
  })
})
