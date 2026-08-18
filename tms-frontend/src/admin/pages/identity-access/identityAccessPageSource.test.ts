import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const pageSource = readFileSync(new URL('./IdentityAccessPage.vue', import.meta.url), 'utf8')
const overviewSource = readFileSync(
  new URL('./components/AdminOverview.vue', import.meta.url),
  'utf8',
)
const matrixSource = readFileSync(
  new URL('./components/RolePermissionMatrix.vue', import.meta.url),
  'utf8',
)
const tableSource = readFileSync(
  new URL('./components/UserTable.vue', import.meta.url),
  'utf8',
)
const editorSource = readFileSync(
  new URL('./components/UserEditorDrawer.vue', import.meta.url),
  'utf8',
)
const approvalSource = readFileSync(
  new URL('./components/RegistrationApprovalDialog.vue', import.meta.url),
  'utf8',
)

describe('independent administrator identity page source', () => {
  it('keeps the page as an orchestrator for account and permission components', () => {
    expect(pageSource).toContain("import AdminOverview from './components/AdminOverview.vue'")
    expect(pageSource).toContain("import RolePermissionMatrix from './components/RolePermissionMatrix.vue'")
    expect(pageSource).toContain('v-if="activeSection === \'accounts\'"')
    expect(pageSource).toContain('@show-permissions="activeSection = \'permissions\'"')
    expect(overviewSource).toContain('account.overview.pending')
    expect(matrixSource).toContain('buildSystemRoleAccess(props.roles)')
  })

  it('does not embed or reveal a bootstrap administrator credential', () => {
    const combinedSource = `${pageSource}\n${overviewSource}\n${matrixSource}`
    expect(combinedSource).not.toContain('admin@dg.luenthai.com')
    expect(combinedSource).not.toContain('123456')
  })

  it('keeps fixed role permissions read-only in the browser', () => {
    expect(matrixSource).not.toContain('<ElSwitch')
    expect(matrixSource).not.toContain('updateIdentityRole')
    expect(matrixSource).toContain('account.permissionMatrix.granted')
  })

  it('keeps the permission view focused on role and access results', () => {
    expect(pageSource).not.toContain('account.permissionMatrix.subtitle')
    expect(matrixSource).not.toContain('descriptionKey')
    expect(matrixSource).not.toContain('constraintKey')
    expect(matrixSource).not.toContain('account.permissionMatrix.boundaryNote')
  })

  it('fills the child workspace and keeps all account actions visible', () => {
    expect(pageSource).toContain('height: 100%;')
    expect(pageSource).toContain('.account-page__account-tools')
    expect(pageSource).toContain('overflow: hidden;')
    expect(tableSource).toContain('height="100%"')
    expect(tableSource).toContain("t('account.addUser')")
    expect(tableSource).not.toContain("t('account.addFactory')")
    expect(tableSource).toContain("t('account.sections.permissions')")
    expect(tableSource).toContain("t('account.resetPassword')")
    expect(tableSource).toContain('ref="tableWrapRef"')
    expect(tableSource).toContain('useElementSize(tableWrapRef)')
    expect(tableSource).toContain('tableWrapWidth.value >= 1380')
    expect(tableSource).not.toContain('useMediaQuery')
    expect(tableSource).toContain(":fixed=\"fixRightColumns ? 'right' : false\"")
    expect(tableSource).toContain('size="small"')
    expect(tableSource).toContain('min-width="188"')
    expect(tableSource).toContain('width="176"')
    expect(tableSource).not.toContain('MoreFilled')
    expect(tableSource).not.toContain('<ElDropdown')
  })

  it('lets administrators place one or more workspaces in the personal workspace section', () => {
    expect(pageSource).toContain(':workspaces="workspaces"')
    expect(editorSource).toContain('v-model="form.workspaceCodes"')
    expect(editorSource).toContain('multiple')
    expect(editorSource).toContain('workspaceCodes: isFactory.value ? [] : [...form.workspaceCodes]')
  })

  it('hides and clears workspace selection for factory organizations', () => {
    expect(editorSource).toContain('v-if="!isFactory"')
    expect(editorSource).toContain('workspaceCodes: isFactory.value ? [] : [...form.workspaceCodes]')
    expect(editorSource).toContain('form.workspaceCodes = []')
    expect(approvalSource).toContain('v-if="!isFactory"')
    expect(approvalSource).toContain('workspaceCodes: form.approved && !isFactory.value ? [...form.workspaceCodes] : []')
    expect(approvalSource).toContain('form.workspaceCodes = []')
  })
})
