import { describe, expect, it } from 'vitest'

import { advanceHelperModuleSyncProgress } from './useSettingsPageModel'

describe('settings helper hot-update progress', () => {
  it('keeps advancing beyond the old fixed 92 percent stop', () => {
    expect(advanceHelperModuleSyncProgress(8, 1)).toBe(12)
    expect(advanceHelperModuleSyncProgress(40, 2)).toBe(43)
    expect(advanceHelperModuleSyncProgress(72, 3)).toBe(73)
    expect(advanceHelperModuleSyncProgress(90, 7)).toBe(90)
    expect(advanceHelperModuleSyncProgress(90, 8)).toBe(91)
    expect(advanceHelperModuleSyncProgress(92, 16)).toBe(93)
    expect(advanceHelperModuleSyncProgress(98, 24)).toBe(98)
  })
})
