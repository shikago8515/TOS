import { beforeEach, describe, expect, it, vi } from 'vitest'

const { requestControlPlaneBlobMock } = vi.hoisted(() => ({
  requestControlPlaneBlobMock: vi.fn(),
}))

vi.mock('../../shared/api/controlPlaneClient', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../shared/api/controlPlaneClient')>(),
  requestControlPlaneBlob: requestControlPlaneBlobMock,
}))

import {
  detectAvatarMimeType,
  fetchIdentityUserAvatar,
  maximumAvatarBytes,
  normalizeAvatarMimeType,
  validateAvatarFile,
} from './avatarApi'

beforeEach(() => {
  requestControlPlaneBlobMock.mockReset()
})

describe('avatarApi', () => {
  it('loads another users avatar only through the protected administrator endpoint', async () => {
    const avatar = new Blob(['avatar'], { type: 'image/png' })
    requestControlPlaneBlobMock.mockResolvedValue(avatar)

    await expect(fetchIdentityUserAvatar('user/id')).resolves.toBe(avatar)
    expect(requestControlPlaneBlobMock).toHaveBeenCalledWith({
      path: '/api/v1/admin/users/user%2Fid/avatar',
    })
  })

  it('accepts only the three declared image types within the size boundary', () => {
    expect(() => validateAvatarFile(new File(['png'], 'avatar.png', { type: 'image/png' }))).not.toThrow()
    expect(() => validateAvatarFile(new File(['jpeg'], 'avatar.jpg', { type: 'image/jpeg' }))).not.toThrow()
    expect(() => validateAvatarFile(new File(['jpg'], 'avatar.jpg', { type: 'image/jpg' }))).not.toThrow()
    expect(() => validateAvatarFile(new File(['jpg'], 'avatar.jpg', { type: 'application/octet-stream' }))).not.toThrow()
    expect(() => validateAvatarFile(new File(['webp'], 'avatar.webp', { type: 'image/webp' }))).not.toThrow()
  })

  it('normalizes JPG aliases and extension-only files to image/jpeg before upload', () => {
    expect(normalizeAvatarMimeType({ name: 'avatar.jpg', type: 'image/jpg' })).toBe('image/jpeg')
    expect(normalizeAvatarMimeType({ name: 'avatar.jpeg', type: 'image/pjpeg' })).toBe('image/jpeg')
    expect(normalizeAvatarMimeType({ name: 'avatar.jpg', type: '' })).toBe('image/jpeg')
  })

  it('detects WebP content even when the file has a JPG suffix and JPEG MIME type', async () => {
    const disguisedWebp = new File([
      new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x04, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]),
    ], 'avatar.jpg', { type: 'image/jpeg' })

    expect(await detectAvatarMimeType(disguisedWebp)).toBe('image/webp')
  })

  it('rejects SVG and files larger than three megabytes before upload', () => {
    expect(() => validateAvatarFile(new File(['<svg/>'], 'avatar.svg', { type: 'image/svg+xml' })))
      .toThrow('PNG、JPG、JPEG 或 WebP')
    expect(() => validateAvatarFile(new File(
      [new Uint8Array(maximumAvatarBytes + 1)],
      'avatar.png',
      { type: 'image/png' },
    ))).toThrow('3 MB')
  })
})
