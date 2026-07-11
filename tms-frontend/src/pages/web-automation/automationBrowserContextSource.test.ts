import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

interface SourceContract {
  label: string
  path: string
  required: string[]
}

function readWorkspaceSource(relativePath: string): string {
  return readFileSync(fileURLToPath(new URL(relativePath, import.meta.url)), 'utf8')
}

const directWorkspaceContracts: SourceContract[] = [
  {
    label: 'shipping automation',
    path: '../shipping-automation/components/ShippingAutomationWorkspace.vue',
    required: [
      "import { attachAutomationBrowserContext }",
      'attachAutomationBrowserContext({',
      'appId: currentEntry.appId',
      'automationId: currentEntry.id',
      'runId: rr?.runId',
      'compatibility: { requiresLocalBrowserExtension: true }',
      'JSON.stringify(requestBody)',
    ],
  },
  {
    label: 'xinlongtai shipping automation',
    path: '../xinlongtai-shipping-automation/components/XinlongtaiShippingAutomationWorkspace.vue',
    required: [
      "import { attachAutomationBrowserContext }",
      'attachAutomationBrowserContext({',
      'appId: currentEntry.appId',
      'automationId: currentEntry.id',
      'runId: rr?.runId',
      'compatibility: { requiresLocalBrowserExtension: true }',
      'JSON.stringify(requestBody)',
    ],
  },
  {
    label: 'Infor Nexus auto add file run',
    path: '../infornexus-auto-add/components/InfornexusAutoAddWorkspace.vue',
    required: [
      "import { attachAutomationBrowserContext }",
      'attachAutomationBrowserContext({',
      'appId: currentEntry.appId',
      'automationId: currentEntry.id',
      'runId: rr?.runId',
      'JSON.stringify(requestBody)',
    ],
  },
  {
    label: 'TC INV automation',
    path: '../tc-inv-automation/components/TcInvAutomationWorkspace.vue',
    required: [
      "import { attachAutomationBrowserContext }",
      'attachAutomationBrowserContext({',
      'appId: currentEntry.appId',
      'automationId: currentEntry.id',
      'runId: rr?.runId',
      'JSON.stringify(requestBody)',
    ],
  },
  {
    label: 'Shipping2 released/unreleased bulk automation',
    path: '../shipping-automation-2/components/ShippingAutomation2Workspace.vue',
    required: [
      "import { attachAutomationBrowserContext }",
      'attachAutomationBrowserContext({',
      'appId: currentEntry.appId',
      'automationId: currentEntry.id',
      'runId: rr?.runId',
      'JSON.stringify(requestBody)',
      'getBulkUrl(id)',
    ],
  },
  {
    label: 'PO auto download',
    path: '../po-auto-download/components/PoAutoDownloadWorkspace.vue',
    required: [
      "import { attachAutomationBrowserContext }",
      'const executorPayload = await attachAutomationBrowserContext(payload',
      'appId: currentEntry.appId',
      'automationId: currentEntry.id',
      'runId: runRecord?.runId',
      'JSON.stringify(executorPayload)',
    ],
  },
  {
    label: 'packing list auto download',
    path: '../packing-list-auto-download/components/PackingListAutoDownloadWorkspace.vue',
    required: [
      "import { attachAutomationBrowserContext }",
      'const executorPayload = await attachAutomationBrowserContext(payload',
      'appId: currentEntry.appId',
      'automationId: currentEntry.id',
      'runId: runRecord?.runId',
      'JSON.stringify(executorPayload)',
      'checkpoint: {',
      'resumeMode',
    ],
  },
]

describe('automation browser context source integration', () => {
  it('keeps every direct TOS frontend automation workspace on the shared browser context helper', () => {
    for (const contract of directWorkspaceContracts) {
      const source = readWorkspaceSource(contract.path)

      for (const needle of contract.required) {
        expect(source, `${contract.label} must contain ${needle}`).toContain(needle)
      }
    }
  })

  it('keeps generic web automation scenarios routed through one browser-context attaching retry helper', () => {
    const source = readWorkspaceSource('./WebAutomationScenarioPage.vue')

    for (const needle of [
      "import { attachAutomationBrowserContext }",
      'async function postExecutorWithModuleRetry',
      'const executorRequestBody = await attachAutomationBrowserContext(requestBody',
      'appId: entry.value?.appId',
      'automationId: entry.value?.id',
      'runId: options.runId',
      'compatibility: options.compatibility',
      'postExecutorJson(url, executorRequestBody)',
      "compatibility: { requiresLocalBrowserExtension: true }",
      'prepareTicketOwnerBatchContext(rr?.runId',
    ]) {
      expect(source).toContain(needle)
    }
  })

  it('keeps the manual Infor Nexus opener on the same embedded-browser descriptor contract', () => {
    const source = readWorkspaceSource('./webAutomationApi.ts')

    for (const needle of [
      'openInfornexusAutoAddSearchPage',
      'const body = await attachAutomationBrowserContext({',
      "automationId: 'infornexus-auto-add'",
      'appId: request.appId',
      'runId: request.runId',
      "title: 'Infor Nexus Auto Add Search'",
      '/api/open-infornexus-auto-add-search',
    ]) {
      expect(source).toContain(needle)
    }
  })
})
