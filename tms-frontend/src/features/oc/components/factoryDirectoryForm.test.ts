import { describe, expect, it } from 'vitest'

import {
  createFactoryDirectoryDraft,
  parseFactoryDirectoryClipboard,
  validateFactoryDirectoryDrafts,
} from './factoryDirectoryForm'

describe('factoryDirectoryForm', () => {
  it('parses an Excel two-column paste and skips the header', () => {
    const drafts = parseFactoryDirectoryClipboard(
      'Factory Code\tFactory\r\n1l8006\tDDSLT\r\n4lp009\tNew Factory',
    )

    expect(drafts.map(({ factory_code, factory_name }) => ({ factory_code, factory_name }))).toEqual([
      { factory_code: '1L8006', factory_name: 'DDSLT' },
      { factory_code: '4LP009', factory_name: 'New Factory' },
    ])
  })

  it('normalizes codes and rejects duplicate dynamic rows', () => {
    const result = validateFactoryDirectoryDrafts([
      createFactoryDirectoryDraft('4lp009', 'Factory A'),
      createFactoryDirectoryDraft('4LP009', 'Factory B'),
    ])

    expect(result.items).toEqual([])
    expect(result.error).toContain('4LP009')
  })

  it('requires both code and factory name', () => {
    const result = validateFactoryDirectoryDrafts([
      createFactoryDirectoryDraft('4LP009', ''),
    ])

    expect(result.error).toContain('同时填写')
  })
})
