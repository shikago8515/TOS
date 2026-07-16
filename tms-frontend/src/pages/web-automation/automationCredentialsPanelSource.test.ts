import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

const componentPath = fileURLToPath(new URL('./components/AutomationCredentialsPanel.vue', import.meta.url))
const accountProfileManagerPath = fileURLToPath(new URL('./components/AutomationAccountProfileManager.vue', import.meta.url))
const accountProfileManagerSource = readWorkspaceSource('./components/AutomationAccountProfileManager.vue')
const webAutomationScenarioSource = readWorkspaceSource('./WebAutomationScenarioPage.vue')
const packingListAutoDownloadSource = readWorkspaceSource('../packing-list-auto-download/components/PackingListAutoDownloadWorkspace.vue')
const poAutoDownloadSource = readWorkspaceSource('../po-auto-download/components/PoAutoDownloadWorkspace.vue')
const shippingAutomationSource = readWorkspaceSource('../shipping-automation/components/ShippingAutomationWorkspace.vue')
const dispatchAutomationSource = readWorkspaceSource('../dispatch-automation/components/DispatchAutomationWorkspace.vue')
const shippingAutomation2Source = readWorkspaceSource('../shipping-automation-2/components/ShippingAutomation2Workspace.vue')
const tcInvAutomationSource = readWorkspaceSource('../tc-inv-automation/components/TcInvAutomationWorkspace.vue')
const xoTcInvAutomationSource = readWorkspaceSource('../xo-tc-inv-automation/components/XoTcInvAutomationWorkspace.vue')
const xinlongtaiShippingSource = readWorkspaceSource('../xinlongtai-shipping-automation/components/XinlongtaiShippingAutomationWorkspace.vue')
const infornexusAutoAddSource = readWorkspaceSource('../infornexus-auto-add/components/InfornexusAutoAddWorkspace.vue')

function readWorkspaceSource(relativePath: string): string {
  return readFileSync(fileURLToPath(new URL(relativePath, import.meta.url)), 'utf8').replace(/\r\n/g, '\n')
}

describe('AutomationCredentialsPanel source integration', () => {
  it('provides a shared automation credentials panel component', () => {
    expect(existsSync(componentPath)).toBe(true)
  })

  it('provides a shared account profile manager component', () => {
    expect(existsSync(accountProfileManagerPath)).toBe(true)
    expect(accountProfileManagerSource).toContain('账号档案')
    expect(accountProfileManagerSource).toContain('保存名称')
    expect(accountProfileManagerSource).toContain('profileCaches')
    expect(accountProfileManagerSource).toContain('resolveCredentials')
  })

  it('uses the shared startup progress in generic web automation scenarios too', () => {
    expect(webAutomationScenarioSource).toContain('AutomationStartupProgress')
    expect(webAutomationScenarioSource).toContain('useAutomationStartupProgress')
    expect(webAutomationScenarioSource).toContain('startupActiveRun')
  })

  it('uses the shared account profile manager in all direct Infor Nexus automation pages', () => {
    for (const source of [shippingAutomationSource, dispatchAutomationSource, shippingAutomation2Source, poAutoDownloadSource, packingListAutoDownloadSource, xinlongtaiShippingSource, tcInvAutomationSource, xoTcInvAutomationSource, infornexusAutoAddSource]) {
      expect(source).toContain('AutomationAccountProfileManager')
      expect(source).toContain('credentialProfileRef')
      expect(source).toContain('handleCredentialState')
      expect(source).not.toContain('saveCredentialEditor')
      expect(source).not.toContain('deleteCredentialProfile')
      expect(source).not.toContain('pendingCredentialDeleteKey')
    }
    expect(shippingAutomationSource).not.toContain('AutomationCredentialsPanel')
    expect(dispatchAutomationSource).not.toContain('AutomationCredentialsPanel')
    expect(shippingAutomation2Source).not.toContain('AutomationCredentialsPanel')
    expect(poAutoDownloadSource).not.toContain('AutomationCredentialsPanel')
  })

  it('loads selectable credential options through shared account profile manager', () => {
    expect(accountProfileManagerSource).toContain('fetchExecutorCredentialOptions')
    expect(accountProfileManagerSource).toContain('selectCredentialOption')
    expect(accountProfileManagerSource).toContain('credentialOptions')
    expect(accountProfileManagerSource).toContain('selectedCredentialKey')
    expect(shippingAutomationSource).toContain('resolveCredentials')
    expect(shippingAutomation2Source).toContain('resolveCredentials')
  })

  it('keeps every shared account selector aligned with its action buttons', () => {
    expect(accountProfileManagerSource).toContain('--cap-label-height: 14px;')
    expect(accountProfileManagerSource).toContain('align-items: start;')
    expect(accountProfileManagerSource).toContain('padding-top: calc(var(--cap-label-height) + var(--cap-field-gap));')
    expect(accountProfileManagerSource).toContain('padding-top: 0;')
  })

  it('keeps released Bulk account profile dropdown above the bulk cards', () => {
    expect(shippingAutomation2Source).toContain('.s2-account-card {\n  position: relative;\n  z-index: 20;')
    expect(shippingAutomation2Source).toContain('.s2-stage {\n  position: relative;\n  z-index: 1;')
  })

  it('waits for local executor health after launching shipping automation apps', () => {
    for (const source of [webAutomationScenarioSource, shippingAutomationSource, dispatchAutomationSource, xinlongtaiShippingSource, infornexusAutoAddSource]) {
      expect(source).toContain('async function waitForExecutorHealthReady')
      expect(source).toContain('executor-health-wait-timeout')
      expect(source).toContain('const executorReady = await waitForExecutorHealthReady')
      expect(source).not.toContain('await refreshExecutorState(true)\n    if (!silent)')
    }
  })

  it('does not block shipping runs with Desktop Utility preflight warnings', () => {
    for (const source of [shippingAutomationSource, dispatchAutomationSource, xinlongtaiShippingSource]) {
      expect(source).not.toContain('v-if="showDesktopBridgeWarning"')
      expect(source).not.toContain('desktopBridgeWarning.value')
      expect(source).not.toContain('getInforNexusDesktopBridgeWarning')
    }
  })

  it('checks PO template availability before opening the download endpoint', () => {
    expect(poAutoDownloadSource).toContain('/api/system/config/po-auto-download/template/status')
    expect(poAutoDownloadSource).toContain('/api/system/config/po-auto-download/template/download')
    expect(poAutoDownloadSource.indexOf('TEMPLATE_STATUS_PATH')).toBeLessThan(
      poAutoDownloadSource.indexOf('TEMPLATE_DOWNLOAD_PATH'),
    )
  })

  it('does not resolve encrypted passwords while merely switching account profiles', () => {
    const applyStart = accountProfileManagerSource.indexOf('async function applyCredentialKey')
    const applyEnd = accountProfileManagerSource.indexOf('function applyResolvedCredential')
    expect(applyStart).toBeGreaterThan(-1)
    expect(applyEnd).toBeGreaterThan(applyStart)
    const applyCredentialKeySource = accountProfileManagerSource.slice(applyStart, applyEnd)
    expect(applyCredentialKeySource).not.toContain('resolveAutomationCredentials')
  })

  it('removes the legacy browser credential cache without persisting credentials locally', () => {
    expect(accountProfileManagerSource).toContain("const LOCAL_CREDENTIALS_STORAGE_KEY = 'tos.webAutomation.localCredentials.v1'")
    expect(accountProfileManagerSource).toContain('clearLegacyLocalCredentialStore()')
    expect(accountProfileManagerSource).toContain('window.localStorage.removeItem(LOCAL_CREDENTIALS_STORAGE_KEY)')
    expect(accountProfileManagerSource).not.toContain('window.localStorage.getItem')
    expect(accountProfileManagerSource).not.toContain('window.localStorage.setItem')
    expect(accountProfileManagerSource).not.toContain('LocalCredentialRecord')
    expect(accountProfileManagerSource).not.toContain('readLocalCredential')
    expect(accountProfileManagerSource).not.toContain('saveLocalCredential')
  })

  it('requires backend save and delete success instead of reporting local-only success', () => {
    const saveStart = accountProfileManagerSource.indexOf('async function saveEditor')
    const saveEnd = accountProfileManagerSource.indexOf('function openDelete')
    const deleteStart = accountProfileManagerSource.indexOf('async function deleteProfile')
    const deleteEnd = accountProfileManagerSource.indexOf('async function applyCredentialKey')
    const saveSource = accountProfileManagerSource.slice(saveStart, saveEnd)
    const deleteSource = accountProfileManagerSource.slice(deleteStart, deleteEnd)

    expect(saveSource).toContain('const saved = await saveExecutorCredentials')
    expect(saveSource).not.toContain('已保存到本机')
    expect(saveSource).not.toContain('saved = {')
    expect(deleteSource).toContain('await clearExecutorCredentials(automationId, key)')
    expect(deleteSource).not.toContain('.catch(() => null)')
  })

  it('shows stored password health and preserves an existing password when edit is left blank', () => {
    expect(accountProfileManagerSource).toContain("if (selectedCredentialStatus.value === 'ready') return '密码已安全保存'")
    expect(accountProfileManagerSource).toContain("if (selectedCredentialStatus.value === 'unreadable') return '密码无法解密，请编辑并重新保存'")
    expect(accountProfileManagerSource).toContain("'密码已安全保存，留空表示不修改'")
    expect(accountProfileManagerSource).toContain("draftPassword.value = ''")
    expect(accountProfileManagerSource).toContain("editorMode.value === 'edit' && selectedCredentialStatus.value === 'ready'")
    expect(accountProfileManagerSource).toContain("else cache.resolvedByKey.delete(accountKey)")
    expect(accountProfileManagerSource).not.toContain("draftPassword.value = props.password ||")
  })

  it('guards account option, apply, and resolve responses with generation snapshots', () => {
    const refreshStart = accountProfileManagerSource.indexOf('async function refresh(')
    const resolveStart = accountProfileManagerSource.indexOf('async function resolveCredentials')
    const applyStart = accountProfileManagerSource.indexOf('async function applyCredentialKey')
    const applyEnd = accountProfileManagerSource.indexOf('function applyResolvedCredential')
    const optionsStart = accountProfileManagerSource.indexOf('async function refreshCredentialOptions')
    const optionsEnd = accountProfileManagerSource.indexOf('function emitState')

    expect(accountProfileManagerSource).toContain('type CredentialRequestSnapshot')
    expect(accountProfileManagerSource).toContain('generation: number')
    expect(accountProfileManagerSource).toContain('function isCredentialRequestCurrent')
    expect(accountProfileManagerSource.slice(refreshStart, resolveStart)).toContain('isCredentialRequestCurrent(request)')
    expect(accountProfileManagerSource.slice(resolveStart, applyStart)).toContain('assertCredentialRequestCurrent(request)')
    expect(accountProfileManagerSource.slice(applyStart, applyEnd)).toContain('isCredentialRequestCurrent(activeRequest)')
    expect(accountProfileManagerSource.slice(optionsStart, optionsEnd)).toContain('isCredentialRequestCurrent(request)')
    expect(accountProfileManagerSource.slice(optionsStart, optionsEnd)).toContain('if (isCredentialRequestCurrent(request)) {\n      cache.options = options')
  })
})
