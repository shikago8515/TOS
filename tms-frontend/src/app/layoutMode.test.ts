import { describe, expect, it } from 'vitest'

import {
  shouldUseStandaloneAdminLayout,
  shouldUseStandaloneAuthLayout,
  shouldUseStandaloneCloudLayout,
  shouldUseStandaloneMonitorLayout,
} from './layoutMode'

describe('shouldUseStandaloneAuthLayout', () => {
  it.each(['login', 'register', 'forgot-password', 'change-password'])(
    'keeps %s outside AppShell',
    (name) => {
      expect(shouldUseStandaloneAuthLayout({ name, meta: {} })).toBe(true)
    },
  )

  it('keeps every public route outside AppShell', () => {
    expect(shouldUseStandaloneAuthLayout({ name: 'public', meta: { public: true } })).toBe(true)
  })

  it('renders protected business routes inside AppShell', () => {
    expect(shouldUseStandaloneAuthLayout({ name: 'home', meta: { requiredPermission: 'tos.portal.use' } })).toBe(false)
  })

  it('keeps administrator routes inside the independent admin shell', () => {
    const route = { name: 'admin-console', meta: { appArea: 'admin' as const } }
    expect(shouldUseStandaloneAdminLayout(route)).toBe(true)
    expect(shouldUseStandaloneAuthLayout(route)).toBe(false)
  })

  it('lets AI monitoring leave the administrator shell completely', () => {
    const route = { name: 'admin-run-monitor', meta: { appArea: 'admin' as const, layout: 'monitor' as const } }
    expect(shouldUseStandaloneMonitorLayout(route)).toBe(true)
    expect(shouldUseStandaloneAuthLayout(route)).toBe(false)
  })

  it('uses the standalone cloud portal only for cloud-only accounts', () => {
    const route = { name: 'cloud-drive', meta: { layout: 'cloud' as const } }
    expect(shouldUseStandaloneCloudLayout(route, true)).toBe(true)
    expect(shouldUseStandaloneCloudLayout(route, false)).toBe(false)
    expect(shouldUseStandaloneAuthLayout(route)).toBe(false)
  })
})
