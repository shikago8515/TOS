import { describe, expect, it } from 'vitest'

import { getSidebarGroupIdentity } from './sidebarIdentity'

describe('sidebarIdentity', () => {
  it('provides stable two-letter avatars for every person group', () => {
    expect(getSidebarGroupIdentity('jessica')).toEqual({ initials: 'JE', accent: '#f97316' })
    expect(getSidebarGroupIdentity('sophia')?.initials).toBe('SO')
    expect(getSidebarGroupIdentity('jane')?.initials).toBe('JA')
    expect(getSidebarGroupIdentity('eric')?.initials).toBe('ER')
    expect(getSidebarGroupIdentity('jason')?.initials).toBe('JS')
    expect(getSidebarGroupIdentity('finance-excel')?.initials).toBe('LU')
  })

  it('does not decorate functional navigation groups as people', () => {
    expect(getSidebarGroupIdentity('database')).toBeNull()
    expect(getSidebarGroupIdentity('general-tools')).toBeNull()
  })
})
