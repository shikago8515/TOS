import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

const settingsModelSource = readFileSync(
  fileURLToPath(new URL('../settings/useSettingsPageModel.ts', import.meta.url)),
  'utf8',
)
const appSource = readFileSync(
  fileURLToPath(new URL('../../App.vue', import.meta.url)),
  'utf8',
)
const monitorWorkbenchSource = readFileSync(
  fileURLToPath(new URL('../../admin/pages/run-monitor/components/UserMonitorWorkbench.vue', import.meta.url)),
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
  it('starts automatic binding after download without a profile binding panel', () => {
    expect(profilePageSource).not.toContain('<ProfileTrustedDevicesPanel />')
    expect(profilePageSource).not.toContain("import ProfileTrustedDevicesPanel")
    expect(settingsModelSource).toContain('armAutomaticTrustedDeviceBinding(userId)')
    expect(settingsModelSource).toContain('resumeAutomaticTrustedDeviceBinding(userId)')
    expect(settingsModelSource).toContain('自动绑定当前登录账号，无需再次确认')
    expect(appSource).toContain('resumeAutomaticTrustedDeviceBinding(userId)')
    expect(routerSource).not.toContain("path: '/settings/devices/pair'")
    expect(routerSource).not.toContain("name: 'device-pairing'")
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
