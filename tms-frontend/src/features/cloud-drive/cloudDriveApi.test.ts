// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest'

import { launchCloudDriveSso, openCloudDriveUrl, resolveCloudDriveUrl } from './cloudDriveApi'

afterEach(() => {
  vi.restoreAllMocks()
})

describe('cloud drive browser navigation', () => {
  it('opens the SSO launch route in a new browser tab without replacing TOS', async () => {
    const replace = vi.fn()
    const popup = { opener: window, location: { replace } } as unknown as Window
    const open = vi.spyOn(window, 'open').mockReturnValue(popup)

    await launchCloudDriveSso()

    expect(open).toHaveBeenCalledWith('', '_blank')
    expect(popup.opener).toBeNull()
    expect(replace).toHaveBeenCalledWith(expect.stringContaining('/api/v1/navigation/cloud-drive/sso/launch'))
  })

  it('reports a blocked new tab instead of changing the current location', async () => {
    vi.spyOn(window, 'open').mockReturnValue(null)

    await expect(openCloudDriveUrl('https://drive.example.test/'))
      .rejects.toThrow('浏览器阻止了新窗口')
  })
})

describe('resolveCloudDriveUrl', () => {
  it('resolves the deployed relative cloud drive path against the browser origin', () => {
    expect(resolveCloudDriveUrl('/tos/cloudreve/', 'http://tos.example.test').toString())
      .toBe('http://tos.example.test/tos/cloudreve/')
  })

  it('preserves an absolute HTTPS address', () => {
    expect(resolveCloudDriveUrl('https://drive.example.test/', 'http://tos.example.test').toString())
      .toBe('https://drive.example.test/')
  })

  it('rejects relative paths in a file protocol desktop runtime', () => {
    expect(() => resolveCloudDriveUrl('/tos/cloudreve/', 'null')).toThrow(/绝对/)
  })

  it('rejects unsafe protocols and embedded credentials', () => {
    expect(() => resolveCloudDriveUrl('javascript:alert(1)', 'https://tos.example.test')).toThrow(/协议/)
    expect(() => resolveCloudDriveUrl('https://user:secret@drive.example.test', 'https://tos.example.test'))
      .toThrow(/用户名或密码/)
  })

  it('reports a stable error for malformed addresses', () => {
    expect(() => resolveCloudDriveUrl('http://[invalid', 'https://tos.example.test'))
      .toThrow('共享云盘地址格式无效。')
  })
})
