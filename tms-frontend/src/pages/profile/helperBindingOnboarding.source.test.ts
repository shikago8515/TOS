import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

const profilePanelSource = readFileSync(
  fileURLToPath(new URL('./components/ProfileTrustedDevicesPanel.vue', import.meta.url)),
  'utf8',
)
const monitorWorkbenchSource = readFileSync(
  fileURLToPath(new URL('../../admin/pages/run-monitor/components/UserMonitorWorkbench.vue', import.meta.url)),
  'utf8',
)
const pairingPageSource = readFileSync(
  fileURLToPath(new URL('../device-pairing/DevicePairingPage.vue', import.meta.url)),
  'utf8',
)
const profilePageSource = readFileSync(
  fileURLToPath(new URL('./ProfilePage.vue', import.meta.url)),
  'utf8',
)
const routerSource = readFileSync(
  fileURLToPath(new URL('../../app/router.ts', import.meta.url)),
  'utf8',
)

describe('optional trusted helper onboarding', () => {
  it('keeps the personal profile as the primary three-step onboarding entry', () => {
    expect(profilePageSource).toContain('<ProfileTrustedDevicesPanel />')
    expect(profilePageSource).not.toContain('canManageTrustedDevices')
    expect(profilePanelSource).toContain('启动小助手')
    expect(profilePanelSource).toContain('发起连接')
    expect(profilePanelSource).toContain('确认设备')
    expect(profilePanelSource).toContain('网页会自动检测小助手并打开确认页')
    expect(profilePanelSource).toContain('绑定是可选功能；不绑定不会影响现有任务和其他功能。')
    expect(profilePanelSource).toContain('v-else class="trusted-devices__onboarding"')
    expect(profilePanelSource).toContain('@click="openPairing"')
    expect(profilePanelSource).toContain('createLocalTrustedDevicePairing()')
    expect(profilePanelSource).toContain('query: { userCode: pairing.userCode }')
    expect(profilePanelSource).toContain("pairingMessage.value = error instanceof Error")
    expect(profilePanelSource).toContain('? error.message')
    expect(pairingPageSource).toContain("router.push({ name: 'personal-profile' })")
    expect(routerSource).toMatch(/[\s\S]*path: '\/settings\/devices\/pair'[\s\S]*authenticatedOnly: true/)
  })

  it('shows the current device without offering a second active binding', () => {
    expect(profilePanelSource).toContain('v-else-if="activeDevices.length"')
    expect(profilePanelSource).toContain('每个账号最多绑定一台小助手')
    expect(profilePanelSource).toContain('请先撤销当前设备，再连接新的小助手')
    expect(profilePanelSource).not.toContain('连接新设备')
  })

  it('keeps the admin monitor device view read-only without a binding entry', () => {
    expect(monitorWorkbenchSource).toContain('fetchIdentityAdminDevices')
    expect(monitorWorkbenchSource).toContain(':devices="availableDevices"')
    expect(monitorWorkbenchSource).toContain('UserAutomaticAnalysisRail')
    expect(monitorWorkbenchSource).not.toContain('createLocalTrustedDevicePairing')
    expect(monitorWorkbenchSource).not.toContain('连接本机小助手')
    expect(monitorWorkbenchSource).not.toContain('openHelperPairing')
    expect(monitorWorkbenchSource).not.toContain('helper-pairing-notice')
  })
})
