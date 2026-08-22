import { defineStore } from 'pinia'

import {
  CACHE_PREFIX,
  HOME_URL,
  buildUserScopedStorageKey,
  loadJsonFromStorage,
  removeStoredValue,
  saveJsonToStorage,
} from './cacheStorage'
import { useKeepAliveStore } from './keepAliveStore'

const LEGACY_TABS_STORAGE_KEY = `${CACHE_PREFIX}tabs`
const LEGACY_AUTOMATION_RUNS_PATH = '/automation-runs'
const DOWNLOAD_CENTER_ACTIVITIES_PATH = '/download-center?view=activities'

export type RouteCacheFlag = '0' | '1'

export interface RouteTab {
  icon?: string
  title: string
  path: string
  name: string
  isKeepAlive: RouteCacheFlag
  isAffix: RouteCacheFlag
}

function isRouteTab(value: unknown): value is RouteTab {
  if (!value || typeof value !== 'object') {
    return false
  }

  const item = value as Partial<RouteTab>
  return Boolean(item.title && item.path && item.name)
}

function normalizeTab(tab: RouteTab): RouteTab {
  if (
    tab.path === LEGACY_AUTOMATION_RUNS_PATH
    || tab.path.startsWith(`${LEGACY_AUTOMATION_RUNS_PATH}?`)
  ) {
    return {
      ...tab,
      icon: 'download-center',
      title: '下载中心',
      path: DOWNLOAD_CENTER_ACTIVITIES_PATH,
      name: 'download-center',
      isKeepAlive: '1',
      isAffix: '0',
    }
  }

  return {
    ...tab,
    isAffix: tab.path === HOME_URL ? '1' : tab.isAffix,
    isKeepAlive: tab.isKeepAlive ?? '1',
  }
}

export function normalizeStoredRouteTabs(value: unknown): RouteTab[] {
  if (!Array.isArray(value)) {
    return []
  }

  const uniqueTabs = new Map<string, RouteTab>()
  for (const item of value) {
    if (!isRouteTab(item)) {
      continue
    }

    const tab = normalizeTab(item)
    const existing = uniqueTabs.get(tab.path)
    uniqueTabs.set(tab.path, existing
      ? {
          ...existing,
          ...tab,
          isAffix: existing.isAffix === '1' || tab.isAffix === '1' ? '1' : '0',
        }
      : tab)
  }

  return Array.from(uniqueTabs.values())
}

function tabsStorageKey(userId: string): string {
  return buildUserScopedStorageKey(userId, 'tabs')
}

function loadTabs(userId: string): RouteTab[] {
  if (!userId) return []
  return normalizeStoredRouteTabs(loadJsonFromStorage<RouteTab[]>(tabsStorageKey(userId), []))
}

export const useTabsStore = defineStore('tabs', {
  state: () => ({
    activeUserId: '',
    tabList: [] as RouteTab[],
  }),
  actions: {
    persist() {
      if (!this.activeUserId) return
      saveJsonToStorage(tabsStorageKey(this.activeUserId), this.tabList)
    },
    setUserScope(userId: string) {
      const normalizedUserId = userId.trim()
      if (!normalizedUserId || this.activeUserId === normalizedUserId) return
      this.activeUserId = normalizedUserId
      this.tabList = loadTabs(normalizedUserId)
      removeStoredValue(LEGACY_TABS_STORAGE_KEY)
      this.rebuildKeepAlive()
    },
    resetForLogout() {
      if (this.activeUserId) {
        this.tabList = []
        this.rebuildKeepAlive()
        this.persist()
      }
      this.activeUserId = ''
      this.tabList = []
    },
    rebuildKeepAlive() {
      const keepAliveStore = useKeepAliveStore()
      keepAliveStore.setKeepAliveName(
        this.tabList
          .filter((tab) => tab.isKeepAlive === '1')
          .map((tab) => tab.name),
      )
    },
    ensureHomeTab(tab: RouteTab) {
      const homeTab = normalizeTab({ ...tab, path: HOME_URL, isAffix: '1' })
      const existingIndex = this.tabList.findIndex((item) => item.path === HOME_URL)

      if (existingIndex >= 0) {
        this.tabList[existingIndex] = {
          ...this.tabList[existingIndex],
          ...homeTab,
          isAffix: '1',
        }
        if (existingIndex > 0) {
          const [existingHome] = this.tabList.splice(existingIndex, 1)
          this.tabList.unshift(existingHome)
        }
      } else {
        this.tabList.unshift(homeTab)
      }

      const keepAliveStore = useKeepAliveStore()
      if (homeTab.isKeepAlive === '1') {
        keepAliveStore.addKeepAliveName(homeTab.name)
      }
      this.persist()
    },
    addTab(tab: RouteTab) {
      const nextTab = normalizeTab(tab)
      const keepAliveStore = useKeepAliveStore()

      if (nextTab.isKeepAlive === '1') {
        keepAliveStore.addKeepAliveName(nextTab.name)
      }

      const existingIndex = this.tabList.findIndex((item) => item.path === nextTab.path)
      if (existingIndex >= 0) {
        this.tabList[existingIndex] = {
          ...this.tabList[existingIndex],
          ...nextTab,
        }
        this.persist()
        return
      }

      if (nextTab.path === HOME_URL) {
        this.ensureHomeTab(nextTab)
        return
      }

      this.tabList.push(nextTab)
      this.persist()
    },
    removeTab(tabPath: string, selectedPath: string): string {
      if (tabPath === HOME_URL) {
        return selectedPath
      }

      const targetIndex = this.tabList.findIndex((tab) => tab.path === tabPath)
      const targetTab = this.tabList[targetIndex]
      if (targetIndex < 0 || !targetTab || targetTab.isAffix === '1') {
        return selectedPath
      }

      const keepAliveStore = useKeepAliveStore()
      if (targetTab.isKeepAlive === '1') {
        keepAliveStore.removeKeepAliveName(targetTab.name)
      }

      this.tabList.splice(targetIndex, 1)
      this.persist()

      if (selectedPath !== tabPath) {
        return selectedPath
      }

      return this.tabList[targetIndex]?.path ?? this.tabList[targetIndex - 1]?.path ?? HOME_URL
    },
    closeSideTabs(path: string, side: 'left' | 'right') {
      const targetIndex = this.tabList.findIndex((tab) => tab.path === path)
      if (targetIndex < 0) {
        return
      }

      this.tabList = this.tabList.filter((tab, index) => {
        if (tab.isAffix === '1') {
          return true
        }
        return side === 'left' ? index >= targetIndex : index <= targetIndex
      })
      this.rebuildKeepAlive()
      this.persist()
    },
    closeManyTabs(tabPath?: string) {
      this.tabList = this.tabList.filter((tab) => tab.isAffix === '1' || Boolean(tabPath && tab.path === tabPath))
      this.rebuildKeepAlive()
      this.persist()
    },
    replaceIsAffix(tabPath: string, isAffix: RouteCacheFlag) {
      if (tabPath === HOME_URL) {
        return
      }

      const targetTab = this.tabList.find((tab) => tab.path === tabPath)
      if (!targetTab) {
        return
      }

      targetTab.isAffix = isAffix
      this.persist()
    },
    setTabTitle(title: string, tabPath: string) {
      const targetTab = this.tabList.find((tab) => tab.path === tabPath)
      if (!targetTab) {
        return
      }
      targetTab.title = title
      this.persist()
    },
  },
})
