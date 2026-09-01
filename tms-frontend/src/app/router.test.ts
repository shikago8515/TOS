import { beforeAll, describe, expect, it, vi } from 'vitest'
import { existsSync, readdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

vi.mock('../utils/nprogress', () => ({
  nprogress: {
    start: vi.fn(),
    done: vi.fn(),
  },
}))

import { tosPermissions } from '../domain/accessControl'
import IdentityAccessPage from '../admin/pages/identity-access/IdentityAccessPage.vue'
import OrganizationManagementPage from '../admin/pages/organization-management/OrganizationManagementPage.vue'
import RunMonitorPage from '../admin/pages/run-monitor/RunMonitorPage.vue'
import AutomationTemplatesPage from '../pages/automation-templates/AutomationTemplatesPage.vue'
import DatabaseAllStylesPage from '../pages/database-all-styles/DatabaseAllStylesPage.vue'
import DatabaseDelayReportPage from '../pages/database-delay-report/DatabaseDelayReportPage.vue'
import DatabaseFactoriesPage from '../pages/database-factories/DatabaseFactoriesPage.vue'
import DatabaseFactoryOcPage from '../pages/database-factory-oc/DatabaseFactoryOcPage.vue'
import DownloadCenterPage from '../pages/download-center/DownloadCenterPage.vue'
import DraftPackingComparePage from '../pages/draft-packing-compare/DraftPackingComparePage.vue'
import ExcelTemplateMapperTestPage from '../pages/excel-template-mapper-test/ExcelTemplateMapperTestPage.vue'
import IplexDualTableComparePage from '../pages/iplex-dual-table-compare/IplexDualTableComparePage.vue'
import InfornexusAutoAddPage from '../pages/infornexus-auto-add/InfornexusAutoAddPage.vue'
import JesscaPackingGoodsDescriptionCheckPage from '../pages/jessca-packing-goods-description-check/JesscaPackingGoodsDescriptionCheckPage.vue'
import JesscaTcInvTemplatePage from '../pages/jessca-tc-inv-template/JesscaTcInvTemplatePage.vue'
import JesscaPage from '../pages/jessca/JesscaPage.vue'
import JasonPdfReorderPage from '../pages/jason-pdf-reorder/JasonPdfReorderPage.vue'
import JaneInfornexusPage from '../pages/jane-infornexus/JaneInfornexusPage.vue'
import RoutePlaceholder from '../pages/RoutePlaceholder.vue'
import ReleaseUpdatesPage from '../pages/release-updates/ReleaseUpdatesPage.vue'
import ProcessHistoryResultsPage from '../pages/process-history/ProcessHistoryResultsPage.vue'
import SampleAutomationPage from '../pages/sample-automation/SampleAutomationPage.vue'
import PackingListAutoDownloadPage from '../pages/packing-list-auto-download/PackingListAutoDownloadPage.vue'
import InspectionReportAutoDownloadPage from '../pages/inspection-report-auto-download/PackingListAutoDownloadPage.vue'
import PackingListDispatchAutomationPage from '../pages/packing-list-dispatch-automation/PackingListAutoDownloadPage.vue'
import PoAutoDownloadPage from '../pages/po-auto-download/PoAutoDownloadPage.vue'
import ProfilePage from '../pages/profile/ProfilePage.vue'
import ShippingAutomationPage from '../pages/shipping-automation/ShippingAutomationPage.vue'
import SophiaOcAvailablePage from '../pages/sophia-oc-available/SophiaOcAvailablePage.vue'
import TcInvAutomationPage from '../pages/tc-inv-automation/TcInvAutomationPage.vue'
import TosAgentPage from '../pages/tos-agent/TosAgentPage.vue'
import XoTcInvAutomationPage from '../pages/xo-tc-inv-automation/XoTcInvAutomationPage.vue'
import XinlongtaiShippingAutomationPage from '../pages/xinlongtai-shipping-automation/XinlongtaiShippingAutomationPage.vue'

import { tosRouteDefinitions, tosRouteRedirects } from './routeCatalog'

beforeAll(() => {
  vi.stubGlobal('location', {
    href: 'http://127.0.0.1:5174/#/',
    protocol: 'http:',
    host: '127.0.0.1:5174',
    pathname: '/',
    search: '',
    hash: '',
    assign: vi.fn(),
    reload: vi.fn(),
    replace: vi.fn(),
  })
  vi.stubGlobal('history', {
    length: 1,
    state: null,
    replaceState: vi.fn(),
    pushState: vi.fn(),
    go: vi.fn(),
  })
  vi.stubGlobal('document', {
    querySelector: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  })
  vi.stubGlobal('window', {
    location: globalThis.location,
    history: globalThis.history,
    sessionStorage: {
      getItem: vi.fn(() => null),
      setItem: vi.fn(),
      removeItem: vi.fn(),
    },
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  })
})

describe('router', () => {
  it('routes platform administrators to the independent admin frontend', async () => {
    const { router } = await import('./router')
    const adminRoute = router.getRoutes().find((entry) => entry.path === '/admin')
    const legacyRoute = router.getRoutes().find((entry) => entry.path === '/account-management')

    expect(adminRoute?.name).toBe('admin-console')
    expect(typeof adminRoute?.components?.default).toBe('function')
    const adminPageModule = await (adminRoute?.components?.default as () => Promise<{
      default: unknown
    }>)()
    expect(adminPageModule.default).toBe(IdentityAccessPage)
    expect(adminRoute?.meta.appArea).toBe('admin')
    expect(adminRoute?.meta.layout).toBe('admin')
    expect(adminRoute?.meta.requiredPermission).toBe(tosPermissions.userManage)
    expect(legacyRoute?.redirect).toEqual({ name: 'admin-console' })
    expect(legacyRoute?.meta.appArea).toBe('admin')
  }, 30_000)

  it('reloads the current route when a deployed lazy chunk is no longer available', async () => {
    const { router } = await import('./router')
    const reload = vi.mocked(window.location.reload)
    const routeName = 'stale-chunk-recovery-test'
    reload.mockClear()

    router.addRoute({
      path: '/stale-chunk-recovery-test',
      name: routeName,
      component: () => Promise.reject(new TypeError(
        'Failed to fetch dynamically imported module: https://tos.example.test/assets/OldPage.js',
      )),
      meta: { public: true },
    })

    await expect(router.push({ name: routeName })).rejects.toThrow(
      'Failed to fetch dynamically imported module',
    )

    expect(reload).toHaveBeenCalledTimes(1)
    router.removeRoute(routeName)
  })

  it('routes organization master data to an independent administrator page', async () => {
    const { router } = await import('./router')
    const route = router.getRoutes().find((entry) => entry.path === '/admin/organizations')

    expect(route?.name).toBe('admin-organizations')
    expect(typeof route?.components?.default).toBe('function')
    const pageModule = await (route?.components?.default as () => Promise<{ default: unknown }>)()
    expect(pageModule.default).toBe(OrganizationManagementPage)
    expect(route?.meta.appArea).toBe('admin')
    expect(route?.meta.requiredPermission).toBe(tosPermissions.userManage)
  }, 30_000)

  it('routes live run monitoring to the administrator frontend', async () => {
    const { router } = await import('./router')
    const route = router.getRoutes().find((entry) => entry.path === '/admin/run-monitor')

    expect(route?.name).toBe('admin-run-monitor')
    expect(typeof route?.components?.default).toBe('function')
    const pageModule = await (route?.components?.default as () => Promise<{ default: unknown }>)()
    expect(pageModule.default).toBe(RunMonitorPage)
    expect(route?.meta.appArea).toBe('admin')
    expect(route?.meta.layout).toBe('monitor')
    expect(route?.meta.hideTabs).toBe(true)
    expect(route?.meta.requiredPermission).toBe(tosPermissions.runMonitorView)
  }, 30_000)

  it('shows release history inside the administrator frontend only', async () => {
    const { router } = await import('./router')
    const adminRoute = router.getRoutes().find((entry) => entry.path === '/admin/release-updates')
    const legacyRoute = router.getRoutes().find((entry) => entry.path === '/release-updates')

    expect(adminRoute?.name).toBe('admin-release-updates')
    expect(typeof adminRoute?.components?.default).toBe('function')
    const pageModule = await (adminRoute?.components?.default as () => Promise<{
      default: unknown
    }>)()
    expect(pageModule.default).toBe(ReleaseUpdatesPage)
    expect(adminRoute?.meta.appArea).toBe('admin')
    expect(adminRoute?.meta.layout).toBe('admin')
    expect(adminRoute?.meta.requiredPermission).toBe(tosPermissions.userManage)
    expect(legacyRoute?.redirect).toEqual({ name: 'admin-release-updates' })
    expect(legacyRoute?.meta.requiredPermission).toBe(tosPermissions.userManage)
  }, 30_000)

  it('routes every authenticated account to the componentized personal profile page', async () => {
    const { router } = await import('./router')
    const route = router.getRoutes().find((entry) => entry.path === '/profile')

    expect(route?.name).toBe('personal-profile')
    expect(route?.components?.default).toBe(ProfilePage)
    expect(route?.meta.authenticatedOnly).toBe(true)
    expect(route?.meta.requiredPermission).toBeUndefined()
  }, 30_000)

  it('does not expose a manual helper pairing page', async () => {
    const { router } = await import('./router')
    const route = router.getRoutes().find((entry) => entry.path === '/settings/devices/pair')

    expect(route).toBeUndefined()
  }, 30_000)

  it('reuses the business personal profile inside the administrator shell', async () => {
    const { router } = await import('./router')
    const route = router.getRoutes().find((entry) => entry.path === '/admin/profile')

    expect(route?.name).toBe('admin-personal-profile')
    expect(typeof route?.components?.default).toBe('function')
    const pageModule = await (route?.components?.default as () => Promise<{ default: unknown }>)()
    expect(pageModule.default).toBe(ProfilePage)
    expect(route?.meta.appArea).toBe('admin')
    expect(route?.meta.layout).toBe('admin')
    expect(route?.meta.requiredPermission).toBe(tosPermissions.userManage)
  }, 30_000)
  it('defines only /agent as the canonical named Agent route', () => {
    expect(
      tosRouteDefinitions.filter((route) => route.name === 'tos-agent' || route.path === '/agent'),
    ).toEqual([
      {
        path: '/agent',
        name: 'tos-agent',
        title: 'TOS Agent',
        requiredPermission: tosPermissions.portalUse,
      },
    ])
    expect(tosRouteDefinitions.some((route) => route.path === '/jessca/agent')).toBe(false)
    expect(tosRouteDefinitions.some((route) => route.name === 'jessca-agent')).toBe(false)
  })

  it('keeps each legacy redirect unique and free from redirect loops', () => {
    const redirectsBySource = new Map(tosRouteRedirects.map((redirect) => [redirect.from, redirect.to]))

    expect(tosRouteRedirects.filter((redirect) => redirect.from === '/jessca/agent')).toEqual([
      { from: '/jessca/agent', to: '/agent' },
    ])
    expect(redirectsBySource.size).toBe(tosRouteRedirects.length)

    for (const redirect of tosRouteRedirects) {
      const visited = new Set<string>()
      let path: string | undefined = redirect.from
      while (path && redirectsBySource.has(path)) {
        expect(visited.has(path)).toBe(false)
        visited.add(path)
        path = redirectsBySource.get(path)
      }
    }
  })

  it('routes canonical and compatible Agent paths to TOS Agent after removing the old visible module', async () => {
    const { router } = await import('./router')
    const route = router.getRoutes().find((entry) => entry.path === '/agent')
    const oldJesscaAgentDirectory = resolve(
      dirname(fileURLToPath(import.meta.url)),
      '../pages/jessca-agent',
    )

    expect(route?.name).toBe('tos-agent')
    expect(route?.components?.default).toBe(TosAgentPage)
    expect(route?.components?.default).not.toBe(RoutePlaceholder)
    expect(router.resolve('/agent').name).toBe('tos-agent')
    const legacyRoute = router.getRoutes().find((entry) => entry.path === '/jessca/agent')

    expect(legacyRoute?.redirect).toBe('/agent')
    expect(legacyRoute?.name).toBeUndefined()
    expect(legacyRoute?.components).toBeUndefined()

    const oldJesscaAgentEntries = existsSync(oldJesscaAgentDirectory)
      ? readdirSync(oldJesscaAgentDirectory)
      : []

    expect(oldJesscaAgentEntries).toEqual([])
  })

  it('keeps the Jessca invoice compare canonical route unchanged', async () => {
    const { router } = await import('./router')
    const route = router.getRoutes().find((entry) => entry.path === '/jessca')

    expect(route?.name).toBe('jessca')
    expect(route?.components?.default).toBe(JesscaPage)
    expect(route?.components?.default).not.toBe(RoutePlaceholder)
  })

  it.each([
    ['/database/factories', 'database-factories', DatabaseFactoriesPage],
    ['/database/all-styles', 'database-all-styles', DatabaseAllStylesPage],
    ['/database/delay-report', 'database-delay-report', DatabaseDelayReportPage],
    ['/database/factory-oc', 'database-factory-oc', DatabaseFactoryOcPage],
    ['/sophia/oc-available', 'sophia-oc-available', SophiaOcAvailablePage],
  ])('routes %s to its real OC page', async (path, routeName, component) => {
    const { router } = await import('./router')
    const route = router.getRoutes().find((entry) => entry.path === path)

    expect(route?.name).toBe(routeName)
    expect(route?.components?.default).toBe(component)
    expect(route?.components?.default).not.toBe(RoutePlaceholder)
  }, 30_000)

  it('routes the Jason PDF reorder canonical path to its real page component', async () => {
    const { router } = await import('./router')
    const route = router.getRoutes().find((entry) => entry.path === '/jason/pdf-reorder')

    expect(route?.name).toBe('jason-pdf-reorder')
    expect(route?.components?.default).toBe(JasonPdfReorderPage)
    expect(route?.components?.default).not.toBe(RoutePlaceholder)
  }, 30_000)

  it('redirects the legacy invoice PDF reorder route to the Jason canonical path', async () => {
    const { router } = await import('./router')
    const route = router.getRoutes().find((entry) => entry.path === '/it-invoice-pdf-reorder')

    expect(route?.redirect).toBe('/jason/pdf-reorder')
  }, 30_000)

  it('routes PDF compare through its existing canonical path', async () => {
    const { router } = await import('./router')
    const route = router.getRoutes().find((entry) => entry.path === '/draft-packing-compare')

    expect(route?.name).toBe('draft-packing-compare')
    expect(route?.meta.title).toBe('产地证核对')
    expect(route?.components?.default).toBe(DraftPackingComparePage)
    expect(route?.components?.default).not.toBe(RoutePlaceholder)
  })

  it('routes Jessca TC INV template fill to its real page component', async () => {
    const { router } = await import('./router')
    const route = router.getRoutes().find((entry) => entry.path === '/jessca/tc-inv-template')

    expect(route?.name).toBe('jessca-tc-inv-template')
    expect(route?.components?.default).toBe(JesscaTcInvTemplatePage)
    expect(route?.components?.default).not.toBe(RoutePlaceholder)
  })

  it('routes Jessica Packing List Goods Description check to its real page component', async () => {
    const { router } = await import('./router')
    const route = router.getRoutes().find((entry) => entry.path === '/jessca/packing-goods-description-check')

    expect(route?.name).toBe('jessca-packing-goods-description-check')
    expect(route?.components?.default).toBe(JesscaPackingGoodsDescriptionCheckPage)
    expect(route?.components?.default).not.toBe(RoutePlaceholder)
  })

  it('does not expose the removed web automation hub page', async () => {
    const { router } = await import('./router')
    const route = router.getRoutes().find((entry) => entry.path === '/web-automation')

    expect(route).toBeUndefined()
  })

  it('routes shared cloud-drive groups to the administrator shell', async () => {
    const { router } = await import('./router')
    const route = router.getRoutes().find((entry) => entry.path === '/admin/cloud-drive-groups')

    expect(route?.name).toBe('admin-cloud-drive-groups')
    expect(typeof route?.components?.default).toBe('function')
    expect(route?.meta.appArea).toBe('admin')
    expect(route?.meta.requiredPermission).toBe(tosPermissions.userManage)
  })

  it('does not expose the removed external Infornexus sub-app page', async () => {
    const { router } = await import('./router')
    const route = router.getRoutes().find((entry) => entry.path === '/infornexus')

    expect(route).toBeUndefined()
  })

  it('routes PO auto download to its standalone scenario page component', async () => {
    const { router } = await import('./router')
    const route = router.getRoutes().find((entry) => entry.path === '/web-automation/scenarios/po-auto-download')

    expect(route?.name).toBe('web-automation-scenario-po-auto-download')
    expect(route?.components?.default).toBe(PoAutoDownloadPage)
    expect(route?.components?.default).not.toBe(RoutePlaceholder)
  })

  it('routes packing list auto download to its standalone scenario page component', async () => {
    const { router } = await import('./router')
    const route = router
      .getRoutes()
      .find((entry) => entry.path === '/web-automation/scenarios/packing-list-auto-download')

    expect(route?.name).toBe('web-automation-scenario-packing-list-auto-download')
    expect(route?.components?.default).toBe(PackingListAutoDownloadPage)
    expect(route?.components?.default).not.toBe(RoutePlaceholder)
  })

  it('routes inspection report download to its independent copied page component', async () => {
    const { router } = await import('./router')
    const route = router
      .getRoutes()
      .find((entry) => entry.path === '/web-automation/scenarios/inspection-report-auto-download')

    expect(route?.name).toBe('web-automation-scenario-inspection-report-auto-download')
    expect(route?.components?.default).toBe(InspectionReportAutoDownloadPage)
    expect(route?.components?.default).not.toBe(PackingListAutoDownloadPage)
  })

  it('routes the copied Dispatch placeholder to its standalone packing list page component', async () => {
    const { router } = await import('./router')
    const route = router
      .getRoutes()
      .find((entry) => entry.path === '/web-automation/scenarios/packing-list-dispatch-automation')

    expect(route?.name).toBe('web-automation-scenario-packing-list-dispatch-automation')
    expect(route?.components?.default).toBe(PackingListDispatchAutomationPage)
    expect(route?.components?.default).not.toBe(PackingListAutoDownloadPage)
  })

  it('routes sample automation to its independent copied VENT page component', async () => {
    const { router } = await import('./router')
    const route = router.getRoutes().find((entry) => entry.path === '/web-automation/scenarios/dispatch-automation')

    expect(route?.name).toBe('web-automation-scenario-dispatch-automation')
    expect(route?.components?.default).toBe(SampleAutomationPage)
    expect(route?.components?.default).not.toBe(ShippingAutomationPage)
    expect(route?.components?.default).not.toBe(RoutePlaceholder)
  })

  it('routes shipping automation to its standalone scenario page component', async () => {
    const { router } = await import('./router')
    const route = router.getRoutes().find((entry) => entry.path === '/web-automation/scenarios/shipping-automation')

    expect(route?.name).toBe('web-automation-scenario-shipping-automation')
    expect(route?.components?.default).toBe(ShippingAutomationPage)
    expect(route?.components?.default).not.toBe(RoutePlaceholder)
  })

  it('routes iPlex dual table compare to its real page component', async () => {
    const { router } = await import('./router')
    const route = router.getRoutes().find((entry) => entry.path === '/iplex/dual-table-compare')

    expect(route?.name).toBe('iplex-dual-table-compare')
    expect(route?.components?.default).toBe(IplexDualTableComparePage)
    expect(route?.components?.default).not.toBe(RoutePlaceholder)
  })

  it('routes Jane Infornexus to its real page component', async () => {
    const { router } = await import('./router')
    const route = router.getRoutes().find((entry) => entry.path === '/jane-infornexus')

    expect(route?.name).toBe('jane-infornexus')
    expect(route?.components?.default).toBe(JaneInfornexusPage)
    expect(route?.components?.default).not.toBe(RoutePlaceholder)
  })

  it('routes Eric Infornexus directly to the auto-add workspace page', async () => {
    const { router } = await import('./router')
    const route = router.getRoutes().find((entry) => entry.path === '/eric-infornexus')

    expect(route?.name).toBe('eric-infornexus')
    expect(route?.components?.default).toBe(InfornexusAutoAddPage)
    expect(route?.components?.default).not.toBe(RoutePlaceholder)
  })

  it('redirects the removed Jessica Infornexus route to Eric Infornexus', async () => {
    const { router } = await import('./router')
    const route = router.getRoutes().find((entry) => entry.path === '/jessica-infornexus')

    expect(route?.redirect).toBe('/eric-infornexus')
  })

  it('redirects the removed browser plugins route to Eric Infornexus', async () => {
    const { router } = await import('./router')
    const route = router.getRoutes().find((entry) => entry.path === '/browser-plugins')

    expect(route?.redirect).toBe('/eric-infornexus')
  })

  it('routes Xinlongtai shipping automation to its standalone scenario page component', async () => {
    const { router } = await import('./router')
    const route = router
      .getRoutes()
      .find((entry) => entry.path === '/web-automation/scenarios/xinlongtai-shipping-automation')

    expect(route?.name).toBe('web-automation-scenario-xinlongtai-shipping-automation')
    expect(route?.components?.default).toBe(XinlongtaiShippingAutomationPage)
    expect(route?.components?.default).not.toBe(RoutePlaceholder)
  })

  it('routes TC INV automation to its standalone scenario page component', async () => {
    const { router } = await import('./router')
    const route = router
      .getRoutes()
      .find((entry) => entry.path === '/web-automation/scenarios/tc-inv-automation')

    expect(route?.name).toBe('web-automation-scenario-tc-inv-automation')
    expect(route?.components?.default).toBe(TcInvAutomationPage)
    expect(route?.components?.default).not.toBe(RoutePlaceholder)
  })

  it('routes XO TC INV automation to its standalone scenario page component', async () => {
    const { router } = await import('./router')
    const route = router
      .getRoutes()
      .find((entry) => entry.path === '/web-automation/scenarios/xo-tc-inv-automation')

    expect(route?.name).toBe('web-automation-scenario-xo-tc-inv-automation')
    expect(route?.components?.default).toBe(XoTcInvAutomationPage)
    expect(route?.components?.default).not.toBe(RoutePlaceholder)
  })

  it('routes personal process history results to its standalone page component', async () => {
    const { router } = await import('./router')
    const route = router.getRoutes().find((entry) => entry.path === '/process-history/:personId')

    expect(route?.name).toBe('process-history-results')
    expect(route?.components?.default).toBe(ProcessHistoryResultsPage)
    expect(route?.components?.default).not.toBe(RoutePlaceholder)
  })

  it('routes the unified download center and template management to real page components', async () => {
    const { router } = await import('./router')
    const runsRoute = router.getRoutes().find((entry) => entry.path === '/automation-runs')
    const downloadCenterRoute = router.getRoutes().find((entry) => entry.path === '/download-center')
    const templatesRoute = router.getRoutes().find((entry) => entry.path === '/automation-templates')

    expect(runsRoute?.redirect).toBe('/download-center?view=activities')
    expect(downloadCenterRoute?.name).toBe('download-center')
    expect(downloadCenterRoute?.components?.default).toBe(DownloadCenterPage)
    expect(downloadCenterRoute?.components?.default).not.toBe(RoutePlaceholder)
    expect(templatesRoute?.name).toBe('automation-templates')
    expect(templatesRoute?.components?.default).toBe(AutomationTemplatesPage)
    expect(templatesRoute?.components?.default).not.toBe(RoutePlaceholder)
  })

  it('routes the generic Excel mapper test module to its real page component', async () => {
    const { router } = await import('./router')
    const route = router.getRoutes().find((entry) => entry.path === '/excel-template-mapper-test')

    expect(route?.name).toBe('excel-template-mapper-test')
    expect(route?.components?.default).toBe(ExcelTemplateMapperTestPage)
    expect(route?.components?.default).not.toBe(RoutePlaceholder)
  })
})
