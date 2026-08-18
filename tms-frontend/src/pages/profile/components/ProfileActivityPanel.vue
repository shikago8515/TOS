<template>
  <aside class="activity-panel" aria-labelledby="profile-activity-title">
    <h2 id="profile-activity-title">最近安全活动</h2>

    <ol
      v-if="visibleActivities.length"
      class="activity-list"
      :class="{ 'is-expanded': showAll }"
    >
      <li v-for="activity in visibleActivities" :key="activity.id">
        <span
          class="activity-list__marker"
          :class="{
            'is-danger': activity.resultCode !== 'SUCCESS',
            'is-neutral': isNeutralActivity(activity.actionCode),
          }"
        >
          <ElIcon v-if="isSessionActivity(activity.actionCode)">
            <Monitor />
          </ElIcon>
          <ElIcon v-else-if="isLogoutActivity(activity.actionCode)"><SwitchButton /></ElIcon>
          <AppIcon v-else name="shield-check" />
        </span>

        <div class="activity-list__body">
          <strong>{{ activityLabel(activity.actionCode) }}</strong>
          <p>{{ activityClientSummary(activity) }}</p>
          <time>{{ formatActivityDate(activity.createdAt) }}</time>
        </div>
      </li>
    </ol>

    <ElEmpty v-else description="暂无安全活动" :image-size="72" />

    <button
      v-if="activities.length > collapsedCount"
      class="activity-panel__more"
      type="button"
      :aria-expanded="showAll"
      @click="showAll = !showAll"
    >
      {{ showAll ? '收起活动' : '查看全部活动' }}
      <ElIcon :class="{ 'is-expanded': showAll }"><ArrowRight /></ElIcon>
    </button>
  </aside>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { ArrowRight, Monitor, SwitchButton } from '@element-plus/icons-vue'
import { ElEmpty, ElIcon } from 'element-plus'

import AppIcon from '../../../shared/ui/AppIcon.vue'
import { activityLabel, activityResourceLabel } from '../profileModel'
import type { ProfileActivity } from '../profileTypes'

const props = defineProps<{ activities: ProfileActivity[] }>()

const collapsedCount = 6
const showAll = ref(false)
const visibleActivities = computed(() => (
  showAll.value ? props.activities : props.activities.slice(0, collapsedCount)
))

function isSessionActivity(actionCode: string): boolean {
  return actionCode.includes('SESSION')
}

function isLogoutActivity(actionCode: string): boolean {
  return actionCode.includes('LOGOUT')
}

function isNeutralActivity(actionCode: string): boolean {
  return isSessionActivity(actionCode) || isLogoutActivity(actionCode)
}

function activityClientSummary(activity: ProfileActivity): string {
  const agent = activity.userAgent.toLowerCase()
  const browser = agent.includes('edg/')
    ? 'Edge'
    : agent.includes('chrome/')
      ? 'Chrome'
      : agent.includes('firefox/')
        ? 'Firefox'
        : agent.includes('safari/')
          ? 'Safari'
          : agent.includes('electron')
            ? 'TOS 桌面端'
            : ''
  const platform = agent.includes('windows')
    ? 'Windows'
    : agent.includes('mac os') || agent.includes('macintosh')
      ? 'macOS'
      : agent.includes('iphone') || agent.includes('ipad')
        ? 'iOS'
        : agent.includes('android')
          ? 'Android'
          : agent.includes('linux')
            ? 'Linux'
            : ''
  const fallbackResource = activity.resourceType
    ? activityResourceLabel(activity.resourceType)
    : ''

  return [browser, platform, activity.sourceIp || fallbackResource || '--'].filter(Boolean).join(' · ')
}

function formatActivityDate(value: string): string {
  const date = new Date(value)
  if (!value || Number.isNaN(date.getTime())) return '--'
  const part = (number: number) => String(number).padStart(2, '0')
  return `${date.getFullYear()}-${part(date.getMonth() + 1)}-${part(date.getDate())} ${part(date.getHours())}:${part(date.getMinutes())}:${part(date.getSeconds())}`
}
</script>

<style scoped>
.activity-panel {
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  height: 100%;
  padding: 8px 0 28px 37px;
  border-top: 0;
  border-right: 0;
  border-bottom: 0;
  border-left: 1px solid var(--el-border-color-lighter);
  border-radius: 0;
  background: transparent;
  box-shadow: none;
  overflow: hidden;
}

.activity-panel h2 {
  flex: 0 0 auto;
  margin: 0 0 28px;
  color: var(--el-text-color-primary);
  font-size: 15px;
  font-weight: 680;
  line-height: 1.3;
}

.activity-list {
  flex: 1;
  display: flex;
  flex-direction: column;
  min-height: 0;
  margin: 0;
  padding: 0 9px 0 0;
  list-style: none;
  overflow: hidden;
  overscroll-behavior: contain;
}

.activity-list.is-expanded {
  display: block;
  overflow-x: hidden;
  overflow-y: auto;
  scrollbar-gutter: stable;
}

.activity-list li {
  position: relative;
  display: grid;
  grid-template-columns: 42px minmax(0, 1fr);
  gap: 17px;
  flex: 1 1 0;
  min-height: 76px;
  padding-bottom: 16px;
}

.activity-list.is-expanded li {
  min-height: 92px;
  padding-bottom: 22px;
}

.activity-list li:not(:last-child)::after {
  content: '';
  position: absolute;
  top: 42px;
  bottom: 0;
  left: 20px;
  width: 1px;
  background: var(--el-border-color-lighter);
}

.activity-list__marker {
  z-index: 1;
  display: grid;
  place-items: center;
  width: 40px;
  height: 40px;
  border: 1px solid color-mix(in srgb, var(--el-color-primary) 28%, var(--el-border-color-lighter));
  border-radius: 50%;
  background: var(--el-bg-color);
  color: var(--el-color-primary);
  font-size: 18px;
}

.activity-list__marker .app-icon {
  width: 19px;
  height: 19px;
}

.activity-list__marker.is-neutral {
  border-color: var(--el-border-color-lighter);
  color: var(--el-text-color-regular);
}

.activity-list__marker.is-danger {
  border-color: color-mix(in srgb, var(--el-color-danger) 28%, var(--el-border-color-lighter));
  color: var(--el-color-danger);
}

.activity-list__body {
  min-width: 0;
  padding-top: 4px;
  border: 0;
  border-radius: 0;
  background: transparent;
  box-shadow: none;
}

.activity-list__body strong {
  display: block;
  overflow: hidden;
  color: var(--el-text-color-primary);
  font-size: 12.5px;
  font-weight: 640;
  line-height: 1.35;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.activity-list__body p,
.activity-list__body time {
  display: block;
  margin: 0;
  color: var(--el-text-color-secondary);
  font-size: 10.8px;
  line-height: 1.45;
}

.activity-list__body p {
  margin-top: 7px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.activity-list__body time {
  margin-top: 6px;
}

.activity-panel :deep(.el-empty) {
  flex: 1;
  justify-content: center;
}

.activity-panel__more {
  display: inline-flex;
  align-items: center;
  align-self: flex-start;
  gap: 8px;
  flex: 0 0 auto;
  margin-top: 8px;
  padding: 7px 0;
  border: 0;
  background: transparent;
  color: var(--el-color-primary);
  cursor: pointer;
  font-size: 11.5px;
  font-weight: 620;
}

.activity-panel__more .el-icon {
  transition: transform 0.18s ease;
}

.activity-panel__more .el-icon.is-expanded {
  transform: rotate(90deg);
}

@media (max-width: 1080px) {
  .activity-panel {
    padding-left: 28px;
  }
}

@media (max-width: 860px) {
  .activity-panel {
    height: min(600px, 72dvh);
    margin-top: 34px;
    padding: 28px 0 0;
    border-top: 1px solid var(--el-border-color-lighter);
    border-left: 0;
  }
}

@media (max-width: 560px) {
  .activity-panel h2 {
    margin-bottom: 22px;
  }

  .activity-list li {
    grid-template-columns: 38px minmax(0, 1fr);
    gap: 13px;
  }

  .activity-list li:not(:last-child)::after {
    left: 18px;
  }

  .activity-list__marker {
    width: 36px;
    height: 36px;
    font-size: 16px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .activity-panel__more .el-icon {
    transition: none;
  }
}
</style>
