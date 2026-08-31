import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

function sourceFiles(directory: URL): string[] {
  if (!existsSync(directory)) return []
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const entryUrl = new URL(entry.name + (entry.isDirectory() ? '/' : ''), directory)
    if (entry.isDirectory()) return sourceFiles(entryUrl)
    return /\.(ts|vue)$/.test(entry.name) && !entry.name.endsWith('.test.ts')
      ? [fileURLToPath(entryUrl)]
      : []
  })
}

const adminRoot = new URL('./', import.meta.url)
const frontendRoot = new URL('../', import.meta.url)

describe('administrator frontend boundary', () => {
  it('owns every administrator page, layout, API and component below src/admin', () => {
    const files = sourceFiles(adminRoot)
    const combinedSource = files.map((file) => readFileSync(file, 'utf8')).join('\n')

    expect(files.some((file) => file.endsWith('AdminApp.vue'))).toBe(true)
    expect(files.some((file) => file.endsWith('IdentityAccessPage.vue'))).toBe(true)
    expect(files.some((file) => file.endsWith('OrganizationManagementPage.vue'))).toBe(true)
    expect(files.some((file) => file.endsWith('AdminDownloadCenterPage.vue'))).toBe(true)
    expect(files.some((file) => file.endsWith('RunMonitorPage.vue'))).toBe(true)
    expect(files.some((file) => file.endsWith('runObserverApi.ts'))).toBe(true)
    expect(files.some((file) => file.endsWith('identityAdminApi.ts'))).toBe(true)
    expect(combinedSource).not.toMatch(/from\s+['"](?:\.\.\/){2,}pages\//)
    expect(combinedSource).not.toContain('features/identity')
  })

  it('leaves no administrator component files in business page, layout or feature folders', () => {
    expect(sourceFiles(new URL('./pages/account-management/', frontendRoot))).toEqual([])
    expect(sourceFiles(new URL('./features/identity/', frontendRoot))).toEqual([])
    expect(sourceFiles(new URL('./layout/admin/', frontendRoot))).toEqual([])

    const workspaceSidebar = readFileSync(new URL('./layout/WorkspaceSidebar.vue', frontendRoot), 'utf8')
    const workspaceModel = readFileSync(new URL('./layout/useAppShellModel.ts', frontendRoot), 'utf8')
    expect(workspaceSidebar).not.toContain('/account-management')
    expect(workspaceModel).not.toContain('access:account-management')
  })

  it('loads the administrator application and page as independent async boundaries', () => {
    const appSource = readFileSync(new URL('./App.vue', frontendRoot), 'utf8')
    const routerSource = readFileSync(new URL('./app/router.ts', frontendRoot), 'utf8')
    const adminRouteSource = readFileSync(new URL('./admin/routes.ts', frontendRoot), 'utf8')
    const adminDownloadSource = readFileSync(
      new URL('./admin/pages/download-center/AdminDownloadCenterPage.vue', frontendRoot),
      'utf8',
    )

    expect(appSource).toContain("defineAsyncComponent(() => import('./admin/AdminApp.vue'))")
    expect(appSource).not.toContain("from './layout/AdminShell.vue'")
    expect(routerSource).toContain("import { adminRoutes } from '../admin/routes'")
    expect(routerSource).not.toContain('IdentityAccessPage')
    expect(adminRouteSource).toContain("import('./pages/identity-access/IdentityAccessPage.vue')")
    expect(adminRouteSource).toContain("import('./pages/organization-management/OrganizationManagementPage.vue')")
    expect(adminRouteSource).toContain("import('./pages/download-center/AdminDownloadCenterPage.vue')")
    expect(adminRouteSource).toContain("import('./pages/run-monitor/RunMonitorPage.vue')")
    expect(adminRouteSource).toContain("import('../pages/profile/ProfilePage.vue')")
    expect(adminRouteSource).toContain("import('../pages/release-updates/ReleaseUpdatesPage.vue')")
    expect(adminDownloadSource).toContain(
      '<DownloadCenterWorkspace :key="refreshKey" admin-mode backend-target="remote" />',
    )
  })
})
