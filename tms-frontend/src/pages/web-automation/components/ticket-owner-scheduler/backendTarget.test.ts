import { describe, expect, it } from 'vitest'
import { resolveTicketOwnerSchedulerBackendTarget } from './backendTarget'

describe('resolveTicketOwnerSchedulerBackendTarget', () => {
  it('uses the local backend for a loopback Vite browser', () => {
    expect(resolveTicketOwnerSchedulerBackendTarget('/', false)).toBe('default')
  })

  it('keeps deployed TOS pages on the authenticated server backend', () => {
    expect(resolveTicketOwnerSchedulerBackendTarget('/tos/', false)).toBe('remote')
  })

  it('keeps the desktop helper on its secure remote transport', () => {
    expect(resolveTicketOwnerSchedulerBackendTarget('/', true)).toBe('remote')
  })
})
