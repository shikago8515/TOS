// @vitest-environment jsdom

import { describe, expect, it, vi } from 'vitest'

import {
  attachAutomationBrowserContext,
  normalizeAutomationBrowserDisplayMode,
  resolveCompatibleAutomationBrowserMode,
} from './automationBrowserContext'

describe('automationBrowserContext', () => {
  it('normalizes browser display modes', () => {
    expect(normalizeAutomationBrowserDisplayMode('embedded-if-available')).toBe('embedded_if_available')
    expect(normalizeAutomationBrowserDisplayMode('embedded')).toBe('embedded')
    expect(normalizeAutomationBrowserDisplayMode('unknown', 'local')).toBe('local')
  })

  it('passes local mode without creating an embedded browser session', async () => {
    const createAutomationBrowser = vi.fn()
    const originalElectronApi = window.electronAPI
    window.electronAPI = {
      ...(originalElectronApi || {}),
      createAutomationBrowser,
      getAutomationBrowserMode: vi.fn().mockResolvedValue('local'),
    } as typeof window.electronAPI

    try {
      const body = await attachAutomationBrowserContext({
        fileName: 'input.xlsx',
      }, {
        appId: 'shipping-automation-demo',
        automationId: 'shipping-automation',
        runId: 'run-local',
        title: 'Shipping Automation',
      })

      expect(body).toEqual({
        browserMode: 'local',
        fileName: 'input.xlsx',
      })
      expect(createAutomationBrowser).not.toHaveBeenCalled()
    } finally {
      window.electronAPI = originalElectronApi
    }
  })

  it('creates an embedded child browser descriptor for executor requests', async () => {
    const createAutomationBrowser = vi.fn().mockResolvedValue({
      automationId: 'infornexus-auto-add',
      cdpUrl: 'http://127.0.0.1:9335',
      partition: 'hermes-automation-session-1',
      profile: {
        mode: 'persistent',
        profileId: 'infornexus-auto-add',
      },
      runId: 'run-embedded',
      sessionId: 'session-1',
      tabId: 'browser:session-1',
      title: 'Infor Nexus Auto Add',
      url: 'data:text/html;charset=utf-8,target',
    })
    const originalElectronApi = window.electronAPI
    window.electronAPI = {
      ...(originalElectronApi || {}),
      createAutomationBrowser,
      getAutomationBrowserMode: vi.fn().mockResolvedValue('embedded_if_available'),
    } as typeof window.electronAPI

    try {
      const body = await attachAutomationBrowserContext({
        backendRunId: 'run-embedded',
        fileName: 'ids.xlsx',
      }, {
        appId: 'shipping-automation-demo',
        automationId: 'infornexus-auto-add',
        title: 'Infor Nexus Auto Add',
      })

      expect(createAutomationBrowser).toHaveBeenCalledWith(expect.objectContaining({
        automationId: 'infornexus-auto-add',
        metadata: expect.objectContaining({
          appId: 'shipping-automation-demo',
          automationId: 'infornexus-auto-add',
          runId: 'run-embedded',
        }),
        profile: {
          mode: 'persistent',
          profileId: 'infornexus-auto-add',
        },
        runId: 'run-embedded',
        title: 'Infor Nexus Auto Add',
      }))
      expect(body).toMatchObject({
        automationId: 'infornexus-auto-add',
        browserMode: 'embedded_if_available',
        browserPartition: 'hermes-automation-session-1',
        browserRunContext: {
          automationId: 'infornexus-auto-add',
          browserMode: 'embedded_if_available',
          embedded: {
            automationId: 'infornexus-auto-add',
            cdpUrl: 'http://127.0.0.1:9335',
            partition: 'hermes-automation-session-1',
            runId: 'run-embedded',
            sessionId: 'session-1',
            tabId: 'browser:session-1',
            url: 'data:text/html;charset=utf-8,target',
          },
          profile: {
            mode: 'persistent',
            profileId: 'infornexus-auto-add',
          },
          runId: 'run-embedded',
        },
        browserSessionId: 'session-1',
        browserTabId: 'browser:session-1',
        browserUrl: 'data:text/html;charset=utf-8,target',
        cdpUrl: 'http://127.0.0.1:9335',
        fileName: 'ids.xlsx',
        runId: 'run-embedded',
        embeddedBrowser: {
          automationId: 'infornexus-auto-add',
          cdpUrl: 'http://127.0.0.1:9335',
          partition: 'hermes-automation-session-1',
          runId: 'run-embedded',
          sessionId: 'session-1',
          tabId: 'browser:session-1',
          url: 'data:text/html;charset=utf-8,target',
        },
      })
    } finally {
      window.electronAPI = originalElectronApi
    }
  })

  it('falls back to local mode for automation requests that require a local browser extension', async () => {
    const createAutomationBrowser = vi.fn()
    const originalElectronApi = window.electronAPI
    window.electronAPI = {
      ...(originalElectronApi || {}),
      createAutomationBrowser,
      getAutomationBrowserMode: vi.fn().mockResolvedValue('embedded_if_available'),
    } as typeof window.electronAPI

    try {
      const body = await attachAutomationBrowserContext({
        fileName: 'shipping.xlsx',
      }, {
        appId: 'shipping-automation-demo',
        automationId: 'shipping-automation',
        compatibility: { requiresLocalBrowserExtension: true },
        runId: 'run-shipping',
        title: 'Shipping Automation',
      })

      expect(body).toEqual({
        browserMode: 'local',
        browserModeFallbackReason: 'requires-local-browser-extension',
        fileName: 'shipping.xlsx',
        requestedBrowserMode: 'embedded_if_available',
      })
      expect(createAutomationBrowser).not.toHaveBeenCalled()
    } finally {
      window.electronAPI = originalElectronApi
    }
  })

  it('resolves compatible browser mode metadata without mutating local requests', () => {
    expect(resolveCompatibleAutomationBrowserMode('embedded', {
      compatibility: { requiresLocalBrowserExtension: true },
    })).toEqual({
      browserMode: 'local',
      browserModeFallbackReason: 'requires-local-browser-extension',
      requestedBrowserMode: 'embedded',
    })
    expect(resolveCompatibleAutomationBrowserMode('local', {
      compatibility: { requiresLocalBrowserExtension: true },
    })).toEqual({ browserMode: 'local' })
  })
})
