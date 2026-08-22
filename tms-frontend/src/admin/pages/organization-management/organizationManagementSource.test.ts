import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const pageSource = readFileSync(new URL('./OrganizationManagementPage.vue', import.meta.url), 'utf8')
const dialogSource = readFileSync(
  new URL('./components/OrganizationEditorDialog.vue', import.meta.url),
  'utf8',
)
const accountPageSource = readFileSync(
  new URL('../identity-access/IdentityAccessPage.vue', import.meta.url),
  'utf8',
)
const overviewSource = readFileSync(
  new URL('./components/OrganizationOverview.vue', import.meta.url),
  'utf8',
)
const filterSource = readFileSync(
  new URL('./components/OrganizationFilterBar.vue', import.meta.url),
  'utf8',
)
const tableSource = readFileSync(
  new URL('./components/OrganizationTable.vue', import.meta.url),
  'utf8',
)

describe('organization management page source', () => {
  it('owns organization creation, editing, status maintenance, and guarded deletion', () => {
    expect(pageSource).toContain('createIdentityTenant')
    expect(pageSource).toContain('deleteIdentityTenant')
    expect(pageSource).toContain('updateIdentityTenant')
    expect(pageSource).toContain('updateIdentityTenantStatus')
    expect(pageSource).toContain('confirmDelete')
    expect(pageSource).toContain("type === 'FACTORY'")
    expect(pageSource).toContain('OrganizationEditorDialog')
    expect(dialogSource).toContain("value=\"HEADQUARTERS\"")
    expect(dialogSource).toContain("value=\"FACTORY\"")
  })

  it('keeps ad-hoc organization creation out of the account page', () => {
    expect(accountPageSource).not.toContain('FactoryTenantDialog')
    expect(accountPageSource).not.toContain('factoryDialogOpen')
  })

  it('uses the shared control-plane API instead of direct fetch calls', () => {
    expect(pageSource).not.toMatch(/\bfetch\s*\(/)
    expect(dialogSource).not.toMatch(/\bfetch\s*\(/)
  })

  it('handles save failures without leaking an unhandled component promise', () => {
    expect(pageSource).not.toContain('throw error')
    expect(pageSource).toContain('errorMessage.value = readError(error)')
  })

  it('matches the account-management overview, filter, table, pagination, and editor rhythm', () => {
    expect(pageSource).toContain('OrganizationOverview')
    expect(pageSource).toContain('OrganizationFilterBar')
    expect(pageSource).toContain('OrganizationTable')
    expect(pageSource).toContain('height: 100%;')
    expect(pageSource).toContain('.organization-page__tools')
    expect(overviewSource).toContain('grid-template-columns: repeat(4, minmax(0, 1fr))')
    expect(filterSource).toContain('organization-filter-bar__actions')
    expect(tableSource).toContain('size="small"')
    expect(tableSource).toContain('type="selection"')
    expect(tableSource).toContain('<ElPagination')
    expect(tableSource).toContain('ref="tableWrapRef"')
    expect(tableSource).toContain(":fixed=\"fixRightColumn ? 'right' : false\"")
    expect(dialogSource).toContain('<ElDrawer')
    expect(dialogSource).not.toContain('<ElDialog')
  })
})
