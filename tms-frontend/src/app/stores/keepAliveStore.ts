import { defineStore } from 'pinia'

import {
  CACHE_PREFIX,
  buildUserScopedStorageKey,
  loadJsonFromStorage,
  removeStoredValue,
  saveJsonToStorage,
} from './cacheStorage'

const LEGACY_KEEP_ALIVE_STORAGE_KEY = `${CACHE_PREFIX}keepAlive`

function keepAliveStorageKey(userId: string): string {
  return buildUserScopedStorageKey(userId, 'keepAlive')
}

function loadKeepAliveNames(userId: string): string[] {
  if (!userId) return []
  const names = loadJsonFromStorage<string[]>(keepAliveStorageKey(userId), [])
  return Array.isArray(names) ? [...new Set(names.filter(Boolean))] : []
}

export const useKeepAliveStore = defineStore('keepAlive', {
  state: () => ({
    activeUserId: '',
    keepAliveName: [] as string[],
  }),
  actions: {
    persist() {
      if (!this.activeUserId) return
      saveJsonToStorage(keepAliveStorageKey(this.activeUserId), this.keepAliveName)
    },
    setUserScope(userId: string) {
      const normalizedUserId = userId.trim()
      if (!normalizedUserId || this.activeUserId === normalizedUserId) return
      this.activeUserId = normalizedUserId
      this.keepAliveName = loadKeepAliveNames(normalizedUserId)
      removeStoredValue(LEGACY_KEEP_ALIVE_STORAGE_KEY)
    },
    resetForLogout() {
      if (this.activeUserId) {
        this.keepAliveName = []
        this.persist()
      }
      this.activeUserId = ''
      this.keepAliveName = []
    },
    addKeepAliveName(name: string) {
      if (!name || this.keepAliveName.includes(name)) {
        return
      }
      this.keepAliveName.push(name)
      this.persist()
    },
    removeKeepAliveName(name: string) {
      if (!name) {
        return
      }
      this.keepAliveName = this.keepAliveName.filter((item) => item !== name)
      this.persist()
    },
    setKeepAliveName(names: string[]) {
      this.keepAliveName = [...new Set(names.filter(Boolean))]
      this.persist()
    },
  },
})
