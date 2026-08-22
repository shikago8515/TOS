// @vitest-environment jsdom

import { beforeEach, describe, expect, it, vi } from 'vitest'

const { requestBackendJson } = vi.hoisted(() => ({
  requestBackendJson: vi.fn().mockResolvedValue({ ok: true }),
}))

vi.mock('../api/backendClient', () => ({
  backendIncidentEventName: 'tos:backend-request-incident',
  requestBackendJson,
}))

import {
  captureSystemIncident,
  installSystemIncidentBridge,
  shouldSkipSystemIncident,
} from './systemIncidentBridge'


describe('systemIncidentBridge', () => {
  beforeEach(() => {
    requestBackendJson.mockClear()
    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      value: {
        getRunObserverContext: vi.fn().mockResolvedValue({
          success: true,
          instanceId: 'tos-helper-system-incident-test',
          helperVersion: '1.0.0',
        }),
      },
    })
  })

  it('captures renderer and backend failures without leaking credentials or recursing', async () => {
    installSystemIncidentBridge()
    captureSystemIncident({
      kind: 'frontend.vue_error',
      component: 'vue-renderer',
      summary: 'render failed token=secret-value',
      error: new Error('password=plain-text selector failed'),
    })

    await vi.waitFor(() => expect(requestBackendJson).toHaveBeenCalledTimes(1))
    const request = requestBackendJson.mock.calls[0][0]
    expect(request.path).toBe('/api/run-observer/incidents')
    expect(request.suppressIncidentReporting).toBe(true)
    expect(request.body.fingerprint).toMatch(/^[a-f0-9]{64}$/)
    expect(JSON.stringify(request.body)).not.toContain('secret-value')
    expect(JSON.stringify(request.body)).not.toContain('plain-text')

    window.dispatchEvent(new CustomEvent('tos:backend-request-incident', {
      detail: {
        kind: 'frontend.backend_5xx',
        method: 'POST',
        path: '/api/orders?token=must-not-leak',
        status: 503,
      },
    }))
    await vi.waitFor(() => expect(requestBackendJson).toHaveBeenCalledTimes(2))
    const backendIncident = requestBackendJson.mock.calls[1][0].body
    expect(JSON.stringify(backendIncident)).toContain('/api/orders')
    expect(JSON.stringify(backendIncident)).not.toContain('must-not-leak')
  })

  it('drops user cancellation and business incomplete outcomes before upload', async () => {
    expect(shouldSkipSystemIncident({
      kind: 'automation.stopped',
      component: 'automation',
      summary: 'Stopped',
      initiator: 'user',
      completionReason: 'user_stopped',
    })).toBe(true)
    expect(shouldSkipSystemIncident({
      kind: 'automation.partial',
      component: 'automation',
      summary: 'Two records were not available',
      failureDomain: 'business',
      completionReason: 'business_data_missing',
    })).toBe(true)

    captureSystemIncident({
      kind: 'automation.partial',
      component: 'automation',
      summary: 'Two records were not available',
      failureDomain: 'business',
      completionReason: 'business_data_missing',
    })
    await Promise.resolve()
    expect(requestBackendJson).not.toHaveBeenCalled()
  })
})
