import { defineStore } from 'pinia'

import { fetchCurrentAvatar, removeCurrentAvatar, uploadCurrentAvatar } from './avatarApi'

type AvatarLoadStatus = 'idle' | 'loading' | 'ready' | 'error'

interface AvatarState {
  userId: string
  objectUrl: string
  status: AvatarLoadStatus
  errorMessage: string
  uploadProgress: number
  requestGeneration: number
}

export const useAvatarStore = defineStore('profile-avatar', {
  state: (): AvatarState => ({
    userId: '',
    objectUrl: '',
    status: 'idle',
    errorMessage: '',
    uploadProgress: 0,
    requestGeneration: 0,
  }),
  getters: {
    hasAvatar: (state): boolean => Boolean(state.objectUrl),
  },
  actions: {
    async ensureLoaded(userId: string, force = false): Promise<void> {
      const normalizedUserId = userId.trim()
      if (!normalizedUserId) {
        this.reset()
        return
      }
      if (!force && this.userId === normalizedUserId && (this.status === 'loading' || this.status === 'ready')) {
        return
      }
      const generation = ++this.requestGeneration
      const preserveCurrentAvatar = this.userId === normalizedUserId && Boolean(this.objectUrl)
      if (this.userId !== normalizedUserId) this.releaseObjectUrl()
      this.userId = normalizedUserId
      this.status = 'loading'
      this.errorMessage = ''
      try {
        const avatar = await fetchCurrentAvatar()
        if (generation !== this.requestGeneration || this.userId !== normalizedUserId) return
        this.applyBlob(avatar)
        this.status = 'ready'
      } catch (error) {
        if (generation !== this.requestGeneration || this.userId !== normalizedUserId) return
        if (!preserveCurrentAvatar) this.releaseObjectUrl()
        this.status = 'error'
        this.errorMessage = readAvatarError(error, '头像加载失败，请稍后重试。')
      }
    },
    async upload(userId: string, file: File): Promise<void> {
      const normalizedUserId = userId.trim()
      if (!normalizedUserId) throw new Error('当前账号信息无效，请重新登录。')
      const generation = ++this.requestGeneration
      if (this.userId && this.userId !== normalizedUserId) this.releaseObjectUrl()
      this.userId = normalizedUserId
      this.status = 'loading'
      this.errorMessage = ''
      this.uploadProgress = 0
      try {
        await uploadCurrentAvatar(file, (percentage) => {
          if (generation === this.requestGeneration) this.uploadProgress = percentage
        })
        const persistedAvatar = await fetchCurrentAvatar()
        if (generation !== this.requestGeneration || this.userId !== normalizedUserId) return
        if (!persistedAvatar) {
          throw new Error('头像已提交，但未能从存储中读取，请稍后重试。')
        }
        this.applyBlob(persistedAvatar)
        this.status = 'ready'
        this.errorMessage = ''
        this.uploadProgress = 100
      } catch (error) {
        if (generation === this.requestGeneration && this.userId === normalizedUserId) {
          this.status = 'error'
          this.errorMessage = readAvatarError(error, '头像上传失败，请稍后重试。')
          this.uploadProgress = 0
        }
        throw error
      }
    },
    async remove(userId: string): Promise<void> {
      const normalizedUserId = userId.trim()
      if (!normalizedUserId) throw new Error('当前账号信息无效，请重新登录。')
      const generation = ++this.requestGeneration
      this.status = 'loading'
      this.errorMessage = ''
      try {
        await removeCurrentAvatar()
        if (generation !== this.requestGeneration) return
        this.userId = normalizedUserId
        this.releaseObjectUrl()
        this.status = 'ready'
        this.errorMessage = ''
        this.uploadProgress = 0
      } catch (error) {
        if (generation === this.requestGeneration) {
          this.status = 'error'
          this.errorMessage = readAvatarError(error, '头像删除失败，请稍后重试。')
        }
        throw error
      }
    },
    reset(): void {
      this.requestGeneration += 1
      this.releaseObjectUrl()
      this.userId = ''
      this.status = 'idle'
      this.errorMessage = ''
      this.uploadProgress = 0
    },
    applyBlob(blob: Blob | null): void {
      this.releaseObjectUrl()
      if (!blob || typeof globalThis.URL?.createObjectURL !== 'function') return
      this.objectUrl = globalThis.URL.createObjectURL(blob)
    },
    releaseObjectUrl(): void {
      if (this.objectUrl && typeof globalThis.URL?.revokeObjectURL === 'function') {
        globalThis.URL.revokeObjectURL(this.objectUrl)
      }
      this.objectUrl = ''
    },
  },
})

function readAvatarError(error: unknown, fallback: string): string {
  return error instanceof Error && error.message.trim() ? error.message : fallback
}
