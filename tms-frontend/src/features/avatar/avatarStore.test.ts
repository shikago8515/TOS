import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'

const avatarApiMocks = vi.hoisted(() => ({
  fetchCurrentAvatar: vi.fn(),
  removeCurrentAvatar: vi.fn(),
  uploadCurrentAvatar: vi.fn(),
}))

vi.mock('./avatarApi', () => avatarApiMocks)

import { useAvatarStore } from './avatarStore'

const createObjectUrl = vi.fn()
const revokeObjectUrl = vi.fn()

beforeEach(() => {
  setActivePinia(createPinia())
  vi.clearAllMocks()
  vi.stubGlobal('URL', {
    createObjectURL: createObjectUrl,
    revokeObjectURL: revokeObjectUrl,
  })
  createObjectUrl.mockReturnValue('blob:persisted-avatar')
})

describe('avatarStore', () => {
  it('only displays an uploaded avatar after reading the persisted object back', async () => {
    const selected = new File(['selected'], 'avatar.png', { type: 'image/png' })
    const persisted = new Blob(['persisted'], { type: 'image/png' })
    avatarApiMocks.uploadCurrentAvatar.mockImplementation(async (_file, onProgress) => {
      onProgress?.(60)
      onProgress?.(100)
    })
    avatarApiMocks.fetchCurrentAvatar.mockResolvedValue(persisted)
    const store = useAvatarStore()

    await store.upload('user-1', selected)

    expect(avatarApiMocks.uploadCurrentAvatar).toHaveBeenCalledWith(selected, expect.any(Function))
    expect(avatarApiMocks.fetchCurrentAvatar).toHaveBeenCalledOnce()
    expect(createObjectUrl).toHaveBeenCalledWith(persisted)
    expect(createObjectUrl).not.toHaveBeenCalledWith(selected)
    expect(store.status).toBe('ready')
    expect(store.uploadProgress).toBe(100)
    expect(store.objectUrl).toBe('blob:persisted-avatar')
  })

  it('preserves the current avatar and exposes a stable error state when upload fails', async () => {
    const failure = new Error('头像存储暂时不可用，请稍后重试。')
    avatarApiMocks.uploadCurrentAvatar.mockRejectedValue(failure)
    const store = useAvatarStore()
    store.userId = 'user-1'
    store.objectUrl = 'blob:current-avatar'

    await expect(store.upload(
      'user-1',
      new File(['selected'], 'avatar.png', { type: 'image/png' }),
    )).rejects.toBe(failure)

    expect(store.objectUrl).toBe('blob:current-avatar')
    expect(revokeObjectUrl).not.toHaveBeenCalled()
    expect(store.status).toBe('error')
    expect(store.errorMessage).toBe(failure.message)
    expect(store.uploadProgress).toBe(0)
  })
})
