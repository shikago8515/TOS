<template>
  <aside class="user-navigator" aria-label="注册用户">
    <header class="user-navigator__header">
      <div class="user-navigator__title-box">
        <strong>注册用户</strong>
        <span class="user-count-tag">{{ users.length }} 人</span>
      </div>
      <button type="button" class="icon-refresh-btn" aria-label="刷新注册用户" :disabled="loading" @click="$emit('refresh')">
        <ElIcon :class="{ 'is-loading': loading }"><Refresh /></ElIcon>
      </button>
    </header>

    <div class="user-search-wrapper">
      <label class="user-search">
        <ElIcon class="search-icon"><Search /></ElIcon>
        <input v-model.trim="keyword" type="search" placeholder="搜索姓名、账号或邮箱" aria-label="搜索注册用户">
      </label>
    </div>

    <div v-if="errorMessage" class="user-navigator__error" role="alert">{{ errorMessage }}</div>

    <nav class="user-list" aria-label="用户监控范围">
      <!-- 全部用户选项 -->
      <button
        type="button"
        class="user-item user-item--all"
        :class="{ 'is-active': !selectedUserId }"
        aria-label="监控全部注册用户"
        :aria-current="!selectedUserId ? 'page' : undefined"
        @click="$emit('select', '')"
      >
        <span class="user-avatar user-avatar--all"><ElIcon><UserFilled /></ElIcon></span>
        <span class="user-item__body">
          <span class="user-item__top">
            <strong class="user-name">全部用户</strong>
            <span v-if="overview?.failureRuns" class="error-badge">{{ overview.failureRuns }} 错误</span>
          </span>
          <span class="user-item__bottom">
            <span class="account-text">租户全局运行概览</span>
          </span>
        </span>
      </button>

      <!-- 单个用户列表 -->
      <button
        v-for="user in filteredUsers"
        :key="user.id"
        type="button"
        class="user-item"
        :class="{ 'is-active': selectedUserId === user.id }"
        :aria-current="selectedUserId === user.id ? 'page' : undefined"
        :aria-label="`监控 ${user.displayName || user.username}（${user.username}）`"
        :title="`${user.displayName || user.username} · ${user.username} · ${user.email || ''}`"
        @click="$emit('select', user.id)"
      >
        <span class="user-avatar">{{ initial(user.displayName || user.username) }}</span>
        <span class="user-item__body">
          <span class="user-item__top">
            <strong class="user-name">{{ user.displayName || user.username }}</strong>
            <span v-if="hasError(user.id)" class="error-badge">{{ errorCount(user.id) }} 错误</span>
            <span v-else-if="presenceLabel(user.id)" class="presence-tag" :data-presence="presenceLabel(user.id)">
              {{ presenceLabel(user.id) }}
            </span>
          </span>
          <span class="user-item__bottom">
            <span class="account-text">{{ user.username }}<template v-if="user.email"> · {{ user.email }}</template></span>
          </span>
        </span>
      </button>

      <div v-if="!loading && !filteredUsers.length" class="user-list__empty">
        未找到匹配的用户
      </div>
    </nav>
  </aside>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { Refresh, Search, UserFilled } from '@element-plus/icons-vue'
import { ElIcon } from 'element-plus'

import type { IdentityAdminDevice } from '../../../api/identityAdminApi'
import type { IdentityUser } from '../../../../features/auth/authTypes'
import type { MonitorAutomaticAnalysis, MonitorUserTelemetrySummary } from '../runMonitorTypes'
import { devicePresenceLabel } from '../userMonitorModel'

defineOptions({ name: 'UserAccountNavigator' })
const props = defineProps<{
  users: IdentityUser[]
  devices: IdentityAdminDevice[]
  telemetry: MonitorUserTelemetrySummary[]
  overview: MonitorAutomaticAnalysis | null
  selectedUserId: string
  loading: boolean
  errorMessage: string
}>()
defineEmits<{ select: [userId: string]; refresh: [] }>()

const keyword = ref('')
const telemetryMap = computed(() => new Map(props.telemetry.map((item) => [item.userId, item])))
const filteredUsers = computed(() => {
  const query = keyword.value.toLocaleLowerCase()
  if (!query) return props.users
  return props.users.filter((user) => [user.displayName, user.username, user.email]
    .some((value) => value.toLocaleLowerCase().includes(query)))
})

function telemetryFor(userId: string): MonitorUserTelemetrySummary | undefined {
  return telemetryMap.value.get(userId)
}
function presenceLabel(userId: string): string {
  const label = devicePresenceLabel(props.devices.filter((device) => device.userId === userId))
  return label === '未绑定' ? '' : label
}
function hasError(userId: string): boolean {
  const failureRuns = telemetryFor(userId)?.failureRuns
  return Boolean(failureRuns && failureRuns > 0)
}
function errorCount(userId: string): number {
  return telemetryFor(userId)?.failureRuns || 0
}
function initial(value: string): string { return value.trim().slice(0, 1).toUpperCase() || '?' }
</script>

<style scoped>
.user-navigator {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  border-right: 1px solid var(--monitor-border);
  background: var(--monitor-sidebar);
}
.user-navigator__header {
  display: flex;
  height: 52px;
  flex: 0 0 auto;
  align-items: center;
  justify-content: space-between;
  padding: 0 14px;
  border-bottom: 1px solid var(--monitor-border);
}
.user-navigator__title-box {
  display: flex;
  align-items: center;
  gap: 8px;
}
.user-navigator__title-box strong {
  color: var(--monitor-text);
  font-size: 13px;
  font-weight: 700;
}
.user-count-tag {
  display: inline-flex;
  align-items: center;
  padding: 1px 7px;
  border-radius: 999px;
  background: var(--monitor-fill);
  color: var(--monitor-muted);
  font-size: 11px;
  font-weight: 500;
}
.icon-refresh-btn {
  display: grid;
  width: 28px;
  height: 28px;
  place-items: center;
  border: 1px solid var(--monitor-border);
  border-radius: 7px;
  background: var(--monitor-surface);
  color: var(--monitor-muted);
  cursor: pointer;
  transition: all 0.15s ease;
}
.icon-refresh-btn:hover {
  border-color: var(--monitor-accent);
  color: var(--monitor-accent);
}
.user-search-wrapper {
  flex: 0 0 auto;
  padding: 10px 12px 6px;
}
.user-search {
  display: flex;
  align-items: center;
  gap: 6px;
  height: 32px;
  padding: 0 10px;
  border: 1px solid var(--monitor-border);
  border-radius: 8px;
  background: var(--monitor-fill);
  color: var(--monitor-muted);
  transition: border-color 0.15s ease, background 0.15s ease;
}
.user-search:focus-within {
  border-color: var(--monitor-accent);
  background: var(--monitor-surface);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--monitor-accent) 15%, transparent);
}
.search-icon {
  font-size: 13px;
}
.user-search input {
  min-width: 0;
  flex: 1;
  border: 0;
  outline: 0;
  background: transparent;
  color: var(--monitor-text);
  font: inherit;
  font-size: 12px;
}
.user-search input::placeholder {
  color: var(--monitor-muted);
}
.user-navigator__error {
  margin: 6px 12px;
  padding: 7px 10px;
  border-radius: 6px;
  background: var(--monitor-error-soft);
  color: var(--monitor-error);
  font-size: 11px;
}
.user-list {
  flex: 1;
  overflow-x: hidden;
  overflow-y: auto;
  padding: 4px 8px 12px;
}
.user-item {
  display: flex;
  width: 100%;
  align-items: center;
  gap: 10px;
  margin: 2px 0;
  padding: 8px 10px;
  border: 1px solid transparent;
  border-radius: 8px;
  background: transparent;
  color: var(--monitor-text);
  cursor: pointer;
  font: inherit;
  text-align: left;
  transition: background 0.15s ease, border-color 0.15s ease;
}
.user-item:hover {
  background: var(--monitor-fill);
}
.user-item.is-active {
  border-color: color-mix(in srgb, var(--monitor-accent) 30%, var(--monitor-border));
  background: var(--monitor-user-bubble);
}
.user-avatar {
  display: grid;
  width: 32px;
  height: 32px;
  flex: 0 0 auto;
  place-items: center;
  border-radius: 8px;
  background: color-mix(in srgb, var(--monitor-accent) 12%, var(--monitor-surface));
  color: var(--monitor-accent);
  font-size: 12px;
  font-weight: 700;
}
.user-avatar--all {
  background: var(--monitor-fill);
  color: var(--monitor-text-secondary);
}
.user-item.is-active .user-avatar--all {
  background: var(--monitor-accent);
  color: #fff;
}
.user-item__body {
  display: flex;
  min-width: 0;
  flex: 1;
  flex-direction: column;
  gap: 2px;
}
.user-item__top {
  display: flex;
  min-width: 0;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}
.user-name {
  overflow: hidden;
  color: var(--monitor-text);
  font-size: 12.5px;
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.error-badge {
  display: inline-flex;
  align-items: center;
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--monitor-error-soft);
  color: var(--monitor-error);
  font-size: 10.5px;
  font-weight: 600;
  white-space: nowrap;
}
.presence-tag {
  display: inline-flex;
  align-items: center;
  color: var(--monitor-muted);
  font-size: 11px;
  white-space: nowrap;
}
.presence-tag[data-presence='最近活跃'],
.presence-tag[data-presence='已绑定'] {
  color: var(--monitor-success);
}
.user-item__bottom {
  display: flex;
  min-width: 0;
  align-items: center;
}
.account-text {
  overflow: hidden;
  color: var(--monitor-muted);
  font-size: 11px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.user-list__empty {
  padding: 32px 8px;
  color: var(--monitor-muted);
  font-size: 12px;
  text-align: center;
}
.is-loading { animation: user-nav-spin .8s linear infinite; }
button:focus-visible, input:focus-visible { outline: 2px solid var(--monitor-accent); outline-offset: 2px; }
@keyframes user-nav-spin { to { transform: rotate(360deg); } }

@media (max-width: 1024px) {
  .user-navigator__header { justify-content: center; padding: 0; }
  .user-navigator__title-box, .user-search-wrapper, .user-item__body { display: none; }
  .user-list { padding: 8px 4px; }
  .user-item { justify-content: center; padding: 6px 0; }
}

@media (prefers-reduced-motion: reduce) { .is-loading { animation-duration: 1.8s; } }
</style>
