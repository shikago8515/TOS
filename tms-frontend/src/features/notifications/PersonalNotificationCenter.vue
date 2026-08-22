<template>
  <ElPopover
    v-model:visible="visible"
    placement="bottom-end"
    trigger="click"
    :width="420"
    :offset="12"
    :show-arrow="false"
    :popper-style="popoverStyle"
    popper-class="tos-personal-notification-popper"
    @show="handleOpen"
  >
    <template #reference>
      <button
        class="personal-notification-trigger"
        :class="{ 'is-open': visible, 'has-unread': unreadCount > 0 }"
        type="button"
        aria-haspopup="dialog"
        :aria-expanded="visible"
        aria-label="打开个人通知"
        title="个人通知"
      >
        <AppIcon name="bell" />
        <span v-if="unreadCount > 0" class="personal-notification-trigger__badge" aria-hidden="true">
          {{ unreadBadgeLabel }}
        </span>
        <span class="sr-only" aria-live="polite">{{ unreadCount }} 条未读通知</span>
      </button>
    </template>

    <section class="personal-notification-panel" aria-label="个人通知中心">
      <header class="personal-notification-panel__header">
        <div class="personal-notification-panel__heading">
          <strong>个人通知</strong>
        </div>
        <button
          class="personal-notification-panel__read-all"
          type="button"
          :disabled="unreadCount === 0 || markingAll"
          @click="markAllRead"
        >
          {{ markingAll ? '处理中' : '全部已读' }}
        </button>
      </header>

      <div class="personal-notification-panel__toolbar">
        <div class="personal-notification-tabs" role="tablist" aria-label="通知筛选">
          <button
            type="button"
            role="tab"
            :aria-selected="activeFilter === 'all'"
            :class="{ 'is-active': activeFilter === 'all' }"
            @click="activeFilter = 'all'"
          >
            全部
          </button>
          <button
            type="button"
            role="tab"
            :aria-selected="activeFilter === 'unread'"
            :class="{ 'is-active': activeFilter === 'unread' }"
            @click="activeFilter = 'unread'"
          >
            未读
            <span>{{ unreadCount }}</span>
          </button>
        </div>
      </div>

      <div class="personal-notification-panel__body">
        <div v-if="loading && items.length === 0" class="notification-state" role="status">
          <span class="notification-state__pulse" aria-hidden="true" />
          <strong>正在同步个人通知</strong>
        </div>

        <div v-else-if="errorMessage && items.length === 0" class="notification-state notification-state--error">
          <span class="notification-state__icon"><AppIcon name="alert-circle" /></span>
          <strong>通知暂时无法加载</strong>
          <p>{{ errorMessage }}</p>
          <button type="button" @click="refresh(false)">重新加载</button>
        </div>

        <div v-else-if="items.length === 0" class="notification-state notification-state--empty">
          <span class="notification-state__icon"><AppIcon name="bell" /></span>
          <strong>{{ activeFilter === 'unread' ? '没有未读消息' : '暂时没有个人通知' }}</strong>
        </div>

        <div v-else class="personal-notification-list" role="list">
          <button
            v-for="item in items"
            :key="item.id"
            class="personal-notification-item"
            :class="[
              `is-${item.severity.toLowerCase()}`,
              { 'is-unread': !item.readAt, 'is-pending': pendingReadIds.has(item.id) },
            ]"
            type="button"
            role="listitem"
            @click="activateNotification(item)"
          >
            <span class="personal-notification-item__rail" aria-hidden="true" />
            <span class="personal-notification-item__icon" aria-hidden="true">
              <AppIcon :name="notificationIconName(item)" />
            </span>
            <span class="personal-notification-item__content">
              <span class="personal-notification-item__eyebrow">
                <em>{{ notificationCategoryLabel(item.category) }}</em>
                <time :datetime="item.occurredAt">{{ formatNotificationTime(item.occurredAt) }}</time>
              </span>
              <strong>{{ item.title }}</strong>
              <span class="personal-notification-item__message">{{ item.message }}</span>
            </span>
            <span v-if="!item.readAt" class="personal-notification-item__unread" aria-label="未读" />
            <AppIcon v-if="item.actionPath" name="chevron-right" class="personal-notification-item__arrow" />
          </button>
        </div>
      </div>

      <footer class="personal-notification-panel__footer">
        <span
          v-if="items.length > 0"
          class="personal-notification-panel__loaded-count"
          :class="{ 'is-error': errorMessage }"
          role="status"
        >
          {{ errorMessage ? '加载失败，请重试' : `已显示 ${items.length} 条` }}
        </span>
        <span v-else />
        <div class="personal-notification-panel__footer-actions">
          <button
            v-if="hasMore"
            type="button"
            :disabled="loading || loadingMore"
            @click="loadMore"
          >
            {{ loadingMore ? '加载中…' : '加载更多' }}
          </button>
          <button type="button" :disabled="loading || loadingMore" @click="refresh(false)">
            <AppIcon name="refresh" :class="{ 'is-spinning': loading }" />
            刷新
          </button>
        </div>
      </footer>
    </section>
  </ElPopover>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch, type CSSProperties } from 'vue'
import { ElPopover } from 'element-plus'

import AppIcon from '../../shared/ui/AppIcon.vue'
import { buildControlPlaneUrl } from '../../shared/api/controlPlaneClient'
import {
  fetchPersonalNotifications,
  markAllPersonalNotificationsRead,
  markPersonalNotificationRead,
} from './notificationApi'
import {
  formatNotificationTime,
  notificationCategoryLabel,
  notificationIconName,
} from './notificationModel'
import type { PersonalNotification } from './notificationTypes'
import type { ElectronNotificationSignal } from '../../types/electronApi'

const emit = defineEmits<{
  navigate: [path: string]
}>()

const POLL_INTERVAL_MS = 60_000
const STALE_AFTER_MS = 15_000
const FEED_PAGE_SIZE = 12
const MAXIMUM_DESKTOP_NOTIFICATION_IDS = 500
const visible = ref(false)
const loading = ref(true)
const loadingMore = ref(false)
const markingAll = ref(false)
const activeFilter = ref<'all' | 'unread'>('all')
const items = ref<PersonalNotification[]>([])
const unreadCount = ref(0)
const hasMore = ref(false)
const nextCursor = ref('')
const errorMessage = ref('')
const pendingReadIds = ref<Set<string>>(new Set())
const lastLoadedAt = ref(0)
let requestGeneration = 0
let pollTimer: number | null = null
let browserNotificationStream: EventSource | null = null
let removeNotificationSignalListener: (() => void) | null = null
let removeAppNavigateListener: (() => void) | null = null
const desktopNotifiedIds = new Set<string>()

const popoverStyle: CSSProperties = {
  padding: '0',
  border: 'none',
  borderRadius: '16px',
  overflow: 'hidden',
}

const unreadBadgeLabel = computed(() => (unreadCount.value > 99 ? '99+' : String(unreadCount.value)))

watch(activeFilter, () => {
  if (visible.value) void refresh(false)
})

onMounted(() => {
  void initializeNotifications()
  pollTimer = window.setInterval(() => {
    if (document.visibilityState === 'visible') void refresh(true)
  }, POLL_INTERVAL_MS)
  document.addEventListener('visibilitychange', handleVisibilityChange)
})

onBeforeUnmount(() => {
  requestGeneration += 1
  if (pollTimer !== null) window.clearInterval(pollTimer)
  browserNotificationStream?.close()
  browserNotificationStream = null
  removeNotificationSignalListener?.()
  removeNotificationSignalListener = null
  removeAppNavigateListener?.()
  removeAppNavigateListener = null
  void window.electronAPI?.stopNotificationStream?.()
  document.removeEventListener('visibilitychange', handleVisibilityChange)
})

async function initializeNotifications(): Promise<void> {
  await refresh(false)
  await startNotificationRealtime()
}

async function startNotificationRealtime(): Promise<void> {
  const electronApi = window.electronAPI
  if (electronApi?.startNotificationStream && electronApi.onNotificationSignal) {
    removeNotificationSignalListener = electronApi.onNotificationSignal((signal) => {
      void handleRealtimeSignal(signal)
    })
    removeAppNavigateListener = electronApi.onAppNavigate?.((path) => {
      if (path.startsWith('/')) emit('navigate', path)
    }) ?? null
    const result = await electronApi.startNotificationStream()
    if (!result.success) {
      errorMessage.value = result.message || '实时通知连接暂时不可用，将继续定时同步。'
    }
    return
  }

  try {
    browserNotificationStream = new EventSource(
      buildControlPlaneUrl('/api/v1/notifications/stream'),
      { withCredentials: true },
    )
    browserNotificationStream.addEventListener('notification', (event) => {
      try {
        const payload = JSON.parse((event as MessageEvent<string>).data) as ElectronNotificationSignal
        void handleRealtimeSignal(payload)
      } catch (_error) {
        // 非法事件由服务端连接恢复和定时拉取兜底，不污染个人通知 UI。
      }
    })
  } catch (_error) {
    browserNotificationStream = null
  }
}

async function handleRealtimeSignal(signal: ElectronNotificationSignal): Promise<void> {
  const notificationId = typeof signal?.notificationId === 'string' ? signal.notificationId.trim() : ''
  if (!notificationId) return
  await refresh(true, notificationId)
}

function handleOpen(): void {
  if (Date.now() - lastLoadedAt.value > STALE_AFTER_MS) {
    void refresh(items.value.length > 0)
  }
}

function handleVisibilityChange(): void {
  if (document.visibilityState === 'visible' && Date.now() - lastLoadedAt.value > STALE_AFTER_MS) {
    void refresh(true)
  }
}

async function refresh(silent: boolean, realtimeNotificationId = ''): Promise<void> {
  const generation = ++requestGeneration
  loadingMore.value = false
  if (!silent) loading.value = true
  errorMessage.value = ''

  try {
    const feed = await fetchPersonalNotifications({
      unreadOnly: activeFilter.value === 'unread',
      limit: FEED_PAGE_SIZE,
    })
    if (realtimeNotificationId) {
      const notification = feed.items.find((item) => item.id === realtimeNotificationId)
      if (notification) await showDesktopFactoryNotification(notification)
    }
    if (generation !== requestGeneration) return
    items.value = feed.items
    unreadCount.value = feed.unreadCount
    hasMore.value = feed.hasMore
    nextCursor.value = feed.nextCursor
    lastLoadedAt.value = Date.now()
  } catch (error) {
    if (generation !== requestGeneration) return
    errorMessage.value = error instanceof Error ? error.message : '请稍后重试'
  } finally {
    if (generation === requestGeneration) loading.value = false
  }
}

async function showDesktopFactoryNotification(item: PersonalNotification): Promise<void> {
  if (item.sourceType !== 'FACTORY_FILE_UPLOAD' || desktopNotifiedIds.has(item.id)) return
  desktopNotifiedIds.add(item.id)
  if (desktopNotifiedIds.size > MAXIMUM_DESKTOP_NOTIFICATION_IDS) {
    const oldestId = desktopNotifiedIds.values().next().value
    if (typeof oldestId === 'string') desktopNotifiedIds.delete(oldestId)
  }

  const electronApi = window.electronAPI
  if (electronApi?.showDesktopNotification) {
    try {
      const result = await electronApi.showDesktopNotification({
        title: item.title,
        body: item.message,
        actionPath: item.actionPath,
      })
      if (!result.success) desktopNotifiedIds.delete(item.id)
    } catch (_error) {
      desktopNotifiedIds.delete(item.id)
    }
    return
  }

  if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
    const notification = new Notification(item.title, { body: item.message })
    notification.onclick = () => {
      window.focus()
      if (item.actionPath) emit('navigate', item.actionPath)
      notification.close()
    }
  }
}

async function loadMore(): Promise<void> {
  if (loading.value || loadingMore.value || !hasMore.value || !nextCursor.value) return

  const generation = ++requestGeneration
  loadingMore.value = true
  errorMessage.value = ''
  try {
    const feed = await fetchPersonalNotifications({
      unreadOnly: activeFilter.value === 'unread',
      limit: FEED_PAGE_SIZE,
      cursor: nextCursor.value,
    })
    if (generation !== requestGeneration) return
    const loadedIds = new Set(items.value.map((item) => item.id))
    items.value = [
      ...items.value,
      ...feed.items.filter((item) => !loadedIds.has(item.id)),
    ]
    unreadCount.value = feed.unreadCount
    hasMore.value = feed.hasMore
    nextCursor.value = feed.nextCursor
    lastLoadedAt.value = Date.now()
  } catch (error) {
    if (generation !== requestGeneration) return
    errorMessage.value = error instanceof Error ? error.message : '加载更多失败'
  } finally {
    if (generation === requestGeneration) loadingMore.value = false
  }
}

async function activateNotification(item: PersonalNotification): Promise<void> {
  const actionPath = item.actionPath
  await ensureRead(item)
  if (actionPath) {
    visible.value = false
    emit('navigate', actionPath)
  }
}

async function ensureRead(item: PersonalNotification): Promise<void> {
  if (item.readAt || pendingReadIds.value.has(item.id)) return

  const previousItems = items.value
  const previousUnreadCount = unreadCount.value
  pendingReadIds.value = new Set([...pendingReadIds.value, item.id])
  const readAt = new Date().toISOString()
  items.value = activeFilter.value === 'unread'
    ? items.value.filter((entry) => entry.id !== item.id)
    : items.value.map((entry) => entry.id === item.id ? { ...entry, readAt } : entry)
  unreadCount.value = Math.max(0, unreadCount.value - 1)

  try {
    await markPersonalNotificationRead(item.id)
  } catch (error) {
    items.value = previousItems
    unreadCount.value = previousUnreadCount
    errorMessage.value = error instanceof Error ? error.message : '已读状态保存失败'
  } finally {
    const nextPending = new Set(pendingReadIds.value)
    nextPending.delete(item.id)
    pendingReadIds.value = nextPending
  }
}

async function markAllRead(): Promise<void> {
  if (markingAll.value || unreadCount.value === 0) return
  markingAll.value = true
  errorMessage.value = ''
  try {
    await markAllPersonalNotificationsRead()
    const readAt = new Date().toISOString()
    items.value = activeFilter.value === 'unread'
      ? []
      : items.value.map((item) => item.readAt ? item : { ...item, readAt })
    unreadCount.value = 0
    if (activeFilter.value === 'unread') {
      hasMore.value = false
      nextCursor.value = ''
    }
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '全部已读操作失败'
  } finally {
    markingAll.value = false
  }
}
</script>

<style scoped>
.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}

.personal-notification-trigger {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 38px;
  height: 38px;
  flex: 0 0 38px;
  padding: 0;
  border: 1px solid var(--color-border, #dce4ed);
  border-radius: 10px;
  background: var(--color-surface, #fff);
  color: var(--color-muted, #64748b);
  font: inherit;
  font-size: 17px;
  cursor: pointer;
  transition: border-color 0.18s ease, background 0.18s ease, color 0.18s ease, transform 0.18s ease;
}

.personal-notification-trigger:hover,
.personal-notification-trigger.is-open {
  border-color: #99f6e4;
  background: var(--color-primary-soft, #ecfdf8);
  color: var(--color-primary, #0f766e);
  transform: translateY(-1px);
}

.personal-notification-trigger:focus-visible {
  outline: 3px solid rgba(13, 148, 136, 0.18);
  outline-offset: 2px;
}

.personal-notification-trigger__badge {
  position: absolute;
  top: -6px;
  right: -7px;
  display: grid;
  min-width: 18px;
  height: 18px;
  place-items: center;
  padding: 0 4px;
  border: 2px solid var(--color-surface, #fff);
  border-radius: 999px;
  background: #e5484d;
  color: #fff;
  font-size: 9px;
  font-weight: 800;
  line-height: 1;
  box-shadow: 0 3px 8px rgba(191, 36, 44, 0.25);
}

:global(.tos-personal-notification-popper.el-popper) {
  max-width: calc(100vw - 24px);
  border: 0 !important;
  background: transparent !important;
  box-shadow: 0 28px 70px rgba(25, 46, 72, 0.18), 0 8px 24px rgba(25, 46, 72, 0.1) !important;
}

.personal-notification-panel {
  --notification-ink: #172b4d;
  --notification-muted: #6d7f99;
  --notification-line: #e7edf4;
  --notification-paper: #fff;
  overflow: hidden;
  border: 1px solid rgba(211, 222, 234, 0.9);
  border-radius: 16px;
  background: var(--notification-paper);
  color: var(--notification-ink);
}

.personal-notification-panel__header {
  position: relative;
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  gap: 12px;
  min-height: 64px;
  padding: 14px 16px;
  background:
    radial-gradient(circle at 84% 20%, rgba(32, 178, 170, 0.14), transparent 34%),
    linear-gradient(135deg, #f4fbfa 0%, #f8fbff 68%, #eef5ff 100%);
  border-bottom: 1px solid var(--notification-line);
}

.personal-notification-panel__heading {
  min-width: 0;
}

.personal-notification-panel__heading strong {
  display: block;
  font-size: 18px;
  font-weight: 780;
  letter-spacing: -0.035em;
  line-height: 1.2;
}

.personal-notification-panel__read-all {
  min-height: 32px;
  padding: 0 12px;
  border: 1px solid rgba(15, 143, 135, 0.24);
  border-radius: 9px;
  background: rgba(255, 255, 255, 0.78);
  color: #087f79;
  font: inherit;
  font-size: 11px;
  font-weight: 700;
  cursor: pointer;
}

.personal-notification-panel__read-all:hover:not(:disabled) {
  border-color: #0f8f87;
  background: #fff;
}

.personal-notification-panel__read-all:disabled {
  color: #a7b3c3;
  cursor: not-allowed;
}

.personal-notification-panel__toolbar {
  display: flex;
  align-items: center;
  justify-content: flex-start;
  padding: 8px 12px;
  border-bottom: 1px solid var(--notification-line);
}

.personal-notification-tabs {
  display: flex;
  gap: 4px;
}

.personal-notification-tabs button {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 30px;
  padding: 0 11px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--notification-muted);
  font: inherit;
  font-size: 11px;
  font-weight: 650;
  cursor: pointer;
}

.personal-notification-tabs button.is-active {
  background: #eaf7f5;
  color: #087f79;
}

.personal-notification-tabs button span {
  min-width: 17px;
  padding: 1px 5px;
  border-radius: 999px;
  background: rgba(15, 118, 110, 0.1);
  font-size: 9px;
  text-align: center;
}

.personal-notification-panel__body {
  min-height: 260px;
  max-height: min(520px, calc(100vh - 250px));
  overflow-y: auto;
  scrollbar-color: #c9d6e4 transparent;
  scrollbar-width: thin;
}

.personal-notification-list {
  display: grid;
  padding: 5px 0;
}

.personal-notification-item {
  --item-accent: #4e80dd;
  position: relative;
  display: grid;
  grid-template-columns: 36px minmax(0, 1fr) 8px 14px;
  align-items: start;
  gap: 10px;
  width: 100%;
  padding: 14px 16px 14px 18px;
  border: 0;
  border-bottom: 1px solid var(--notification-line);
  background: #fff;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition: background 0.16s ease;
}

.personal-notification-item:last-child { border-bottom: 0; }
.personal-notification-item:hover { background: #f8fbfd; }
.personal-notification-item.is-unread { background: linear-gradient(90deg, #f3faf9, #fff 48%); }
.personal-notification-item.is-success { --item-accent: #0f9488; }
.personal-notification-item.is-warning { --item-accent: #d58a19; }
.personal-notification-item.is-error { --item-accent: #d94c53; }
.personal-notification-item.is-pending { opacity: 0.7; }

.personal-notification-item__rail {
  position: absolute;
  inset: 11px auto 11px 0;
  width: 3px;
  border-radius: 0 4px 4px 0;
  background: var(--item-accent);
  opacity: 0;
}

.personal-notification-item.is-unread .personal-notification-item__rail { opacity: 1; }

.personal-notification-item__icon {
  display: grid;
  width: 36px;
  height: 36px;
  place-items: center;
  border-radius: 10px;
  background: color-mix(in srgb, var(--item-accent) 11%, white);
  color: var(--item-accent);
  font-size: 17px;
}

.personal-notification-item__content {
  display: block;
  min-width: 0;
}

.personal-notification-item__eyebrow {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 4px;
}

.personal-notification-item__eyebrow em {
  color: var(--item-accent);
  font-size: 9px;
  font-style: normal;
  font-weight: 760;
  letter-spacing: 0.04em;
}

.personal-notification-item__eyebrow time {
  color: #9aa7b7;
  font-size: 9px;
  white-space: nowrap;
}

.personal-notification-item__content > strong {
  display: block;
  overflow: hidden;
  color: var(--notification-ink);
  font-size: 12.5px;
  font-weight: 720;
  line-height: 1.4;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.personal-notification-item__message {
  display: -webkit-box;
  margin-top: 4px;
  overflow: hidden;
  color: var(--notification-muted);
  font-size: 10.5px;
  line-height: 1.55;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
}

.personal-notification-item__unread {
  width: 7px;
  height: 7px;
  margin-top: 7px;
  border-radius: 50%;
  background: var(--item-accent);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--item-accent) 12%, transparent);
}

.personal-notification-item__arrow {
  align-self: center;
  color: #a8b4c3;
  font-size: 13px;
}

.notification-state {
  display: grid;
  min-height: 260px;
  place-items: center;
  align-content: center;
  padding: 30px;
  text-align: center;
}

.notification-state__icon {
  display: grid;
  width: 50px;
  height: 50px;
  place-items: center;
  margin-bottom: 13px;
  border-radius: 15px;
  background: #eef7f7;
  color: #0f8f87;
  font-size: 23px;
}

.notification-state__pulse {
  width: 34px;
  height: 34px;
  margin-bottom: 17px;
  border: 3px solid #d6eeeb;
  border-top-color: #0f8f87;
  border-radius: 50%;
  animation: notification-spin 0.9s linear infinite;
}

.notification-state strong {
  color: var(--notification-ink);
  font-size: 13px;
}

.notification-state p {
  max-width: 290px;
  margin: 7px 0 0;
  color: var(--notification-muted);
  font-size: 10.5px;
  line-height: 1.6;
}

.notification-state button {
  margin-top: 15px;
  padding: 7px 13px;
  border: 1px solid #cfe1e7;
  border-radius: 8px;
  background: #fff;
  color: #0f766e;
  font: inherit;
  font-size: 10.5px;
  font-weight: 700;
  cursor: pointer;
}

.notification-state--error .notification-state__icon {
  background: #fff1f2;
  color: #d94c53;
}

.notification-state--empty .notification-state__icon { color: #5f7fa9; background: #f0f5fb; }

.personal-notification-panel__footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  min-height: 40px;
  padding: 6px 12px;
  border-top: 1px solid var(--notification-line);
  background: #fbfcfe;
}

.personal-notification-panel__loaded-count {
  color: #98a5b5;
  font-size: 9.5px;
}

.personal-notification-panel__loaded-count.is-error { color: #d94c53; }

.personal-notification-panel__footer-actions {
  display: flex;
  align-items: center;
  gap: 4px;
}

.personal-notification-panel__footer button {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  color: #8290a3;
  font-size: 9.5px;
}

.personal-notification-panel__footer button {
  padding: 5px 7px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  font: inherit;
  cursor: pointer;
}

.personal-notification-panel__footer button:hover:not(:disabled) { background: #edf5f5; color: #0f766e; }
.personal-notification-panel__footer button:disabled { cursor: wait; opacity: 0.65; }
.personal-notification-panel__footer .app-icon { font-size: 12px; }
.personal-notification-panel__footer .app-icon.is-spinning { animation: notification-spin 0.9s linear infinite; }

@keyframes notification-spin {
  to { transform: rotate(360deg); }
}

:global(html.dark .tos-personal-notification-popper.el-popper) {
  box-shadow: 0 28px 70px rgba(0, 0, 0, 0.52), 0 8px 24px rgba(0, 0, 0, 0.34) !important;
}

:global(html.dark) .personal-notification-panel {
  --notification-ink: #eef3f8;
  --notification-muted: #aab6c5;
  --notification-line: #303b48;
  --notification-paper: #171c22;
  border-color: #34404c;
}

:global(html.dark) .personal-notification-panel__header {
  background: radial-gradient(circle at 84% 20%, rgba(35, 180, 170, 0.18), transparent 34%), #1b252c;
}

:global(html.dark) .personal-notification-panel__read-all,
:global(html.dark) .personal-notification-item,
:global(html.dark) .notification-state button {
  background: #171c22;
}

:global(html.dark) .personal-notification-item:hover,
:global(html.dark) .personal-notification-item.is-unread {
  background: #1b252c;
}

:global(html.dark) .personal-notification-panel__footer { background: #14191f; }
:global(html.dark) .personal-notification-item__icon { background: rgba(255, 255, 255, 0.06); }

@media (max-width: 560px) {
  .personal-notification-panel__header { grid-template-columns: minmax(0, 1fr) auto; }
  .personal-notification-item { grid-template-columns: 34px minmax(0, 1fr) 7px; }
  .personal-notification-item__arrow { display: none; }
}

@media (prefers-reduced-motion: reduce) {
  .personal-notification-trigger,
  .personal-notification-item { transition: none; }
  .notification-state__pulse,
  .personal-notification-panel__footer .app-icon.is-spinning { animation: none; }
}
</style>
