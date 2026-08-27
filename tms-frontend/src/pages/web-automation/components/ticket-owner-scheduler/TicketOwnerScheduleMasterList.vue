<template>
  <section class="panel plan-panel">
    <header class="panel__header">
      <div class="panel__header-title">
        <span class="title-icon"><AppIcon name="calendar" /></span>
        <div>
          <h3>定时任务</h3>
          <p>共 {{ schedules.length }} 个计划</p>
        </div>
      </div>
      <button
        class="create-btn"
        :class="{ 'create-btn--active': isCreatingNew }"
        type="button"
        @click="$emit('createNew')"
      >
        <AppIcon name="plus" />
        新建任务
      </button>
    </header>

    <div v-if="!schedules.length && !loading" class="empty-state empty-state--plan">
      <AppIcon name="calendar" />
      <strong>暂无定时任务</strong>
      <span>点击上方“新建任务”开始配置</span>
      <button type="button" @click="$emit('viewHistory')">查看历史结果</button>
    </div>

    <div v-else class="plan-list">
      <article
        v-for="schedule in schedules"
        :key="schedule.scheduleId"
        class="plan-item"
        :class="{
          'plan-item--active': selectedScheduleId === schedule.scheduleId,
          'plan-item--disabled': !schedule.enabled,
        }"
        @click="$emit('selectSchedule', schedule)"
      >
        <div class="plan-item__heading">
          <span class="status-dot" :class="{ 'status-dot--active': schedule.enabled }" />
          <div class="plan-item__title-group">
            <strong>{{ schedule.scheduleName }}</strong>
            <small>{{ getScheduleDescription(schedule) }}</small>
          </div>
          <span class="state-tag" :class="{ 'state-tag--paused': !schedule.enabled }">
            {{ schedule.enabled ? '自动执行中' : '已暂停' }}
          </span>
        </div>

        <div class="plan-item__meta-grid">
          <div class="meta-item" :title="getAccountName(schedule.accountKey)">
            <AppIcon name="user" />
            <span>{{ getAccountName(schedule.accountKey) }}</span>
          </div>
          <div class="meta-item" :title="formatDate(schedule.nextRunAtBeijing || schedule.nextRunAt)">
            <AppIcon name="clock" />
            <span>{{ formatDate(schedule.nextRunAtBeijing || schedule.nextRunAt) }}</span>
          </div>
        </div>

        <div class="plan-item__bottom">
          <div class="aux-summary" :title="getAuxiliarySummary(schedule)">
            <AppIcon name="files" />
            <span>{{ getAuxiliarySummary(schedule) }}</span>
          </div>

          <div class="plan-item__actions" @click.stop>
            <button
              class="action-btn action-btn--run"
              type="button"
              :title="isScheduleRunning(schedule.scheduleId) ? '任务执行中' : '立即触发执行'"
              :disabled="triggeringScheduleId === schedule.scheduleId || isScheduleRunning(schedule.scheduleId)"
              @click="$emit('triggerScheduleNow', schedule)"
            >
              <AppIcon
                :name="triggeringScheduleId === schedule.scheduleId || isScheduleRunning(schedule.scheduleId) ? 'loader' : 'zap'"
                :class="{ spin: triggeringScheduleId === schedule.scheduleId || isScheduleRunning(schedule.scheduleId) }"
              />
              {{ isScheduleRunning(schedule.scheduleId) ? '执行中' : '立即触发' }}
            </button>
            <button
              class="action-btn"
              type="button"
              title="编辑此任务"
              :class="{ 'action-btn--active': selectedScheduleId === schedule.scheduleId }"
              @click="$emit('selectSchedule', schedule)"
            >
              编辑
            </button>
            <button
              class="action-btn"
              type="button"
              :title="schedule.enabled ? '暂停任务' : '启用任务'"
              @click="$emit('toggleSchedule', schedule)"
            >
              {{ schedule.enabled ? '暂停' : '启用' }}
            </button>
            <button
              class="action-btn action-btn--danger"
              type="button"
              title="删除任务"
              @click="$emit('deleteSchedule', schedule)"
            >
              删除
            </button>
          </div>
        </div>
      </article>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import AppIcon from '../../../../shared/ui/AppIcon.vue'
import {
  normalizeScheduleAuxiliaryFiles,
  type ScheduleAuxiliaryFiles,
} from './auxiliaryFiles'

export type Account = {
  accountKey: string
  username: string
}

export type Schedule = {
  scheduleId: string
  scheduleName: string
  accountKey: string
  cadence: 'daily' | 'weekly' | 'interval'
  runTime: string
  intervalMinutes: number
  weekdays: number[]
  timezone: string
  enabled: boolean
  maxTicketCount: number
  detailConcurrency: number
  requestFirst: boolean
  notificationEmail: string
  auxiliaryFiles: ScheduleAuxiliaryFiles
  nextRunAt: string
  nextRunAtBeijing: string
}

const props = withDefaults(defineProps<{
  schedules: Schedule[]
  selectedScheduleId?: string
  loading?: boolean
  triggeringScheduleId?: string
  isScheduleRunning: (scheduleId: string) => boolean
  accounts?: Account[]
  selectedAccountKey?: string
  selectedAccountUsername?: string
}>(), {
  selectedScheduleId: '',
  loading: false,
  triggeringScheduleId: '',
  accounts: () => [],
  selectedAccountKey: '',
  selectedAccountUsername: '',
})

defineEmits<{
  createNew: []
  selectSchedule: [schedule: Schedule]
  triggerScheduleNow: [schedule: Schedule]
  toggleSchedule: [schedule: Schedule]
  deleteSchedule: [schedule: Schedule]
  viewHistory: []
}>()

const isCreatingNew = computed(() => !props.selectedScheduleId)

const weekdayOptions = [
  { value: 1, label: '周一' },
  { value: 2, label: '周二' },
  { value: 3, label: '周三' },
  { value: 4, label: '周四' },
  { value: 5, label: '周五' },
  { value: 6, label: '周六' },
  { value: 7, label: '周日' },
]

function getScheduleDescription(schedule: Schedule): string {
  if (schedule.cadence === 'interval') return `每 ${schedule.intervalMinutes} 分钟`
  if (schedule.cadence === 'daily') return `每天 ${schedule.runTime}`
  const labels = weekdayOptions
    .filter((item) => (schedule.weekdays || []).includes(item.value))
    .map((item) => item.label)
    .join('、')
  return `${labels || '未选择日期'} ${schedule.runTime}`
}

function getAuxiliarySummary(schedule: Schedule): string {
  const norm = normalizeScheduleAuxiliaryFiles(schedule.auxiliaryFiles)
  const releaseCount = norm.release.length
  const factoryPriceCount = norm.factoryPrice.length
  if (!releaseCount && !factoryPriceCount) return '无辅助表'
  const parts: string[] = []
  if (releaseCount) parts.push(`Release ${releaseCount} 个`)
  if (factoryPriceCount) parts.push(`Price ${factoryPriceCount} 个`)
  return `${parts.join('，')}（每次自动复用）`
}

function getAccountName(accountKey: string): string {
  const account = props.accounts.find((item) => item.accountKey === accountKey)
  const selectedUsername = accountKey === String(props.selectedAccountKey || '').trim()
    ? props.selectedAccountUsername
    : ''
  return friendlyAccountLabel(accountKey, account?.username || selectedUsername)
}

function friendlyAccountLabel(accountKey: string, username?: string): string {
  const normalizedUsername = String(username || '').trim()
  if (normalizedUsername) return normalizedUsername
  const normalizedAccountKey = String(accountKey || '').trim()
  if (!normalizedAccountKey) return '—'
  return normalizedAccountKey === 'default' ? '默认账号' : normalizedAccountKey
}

function formatDate(value?: string): string {
  if (!value) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return date.toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: 'Asia/Shanghai',
  })
}
</script>

<style scoped>
.plan-panel {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  border: 1px solid #e2e8f0;
  border-radius: 12px;
  background: #ffffff;
  box-shadow: 0 2px 12px rgba(15, 23, 42, 0.04);
  overflow: hidden;
}

.panel__header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 14px;
  border-bottom: 1px solid #edf1f5;
  background: #fafcff;
}

.panel__header-title {
  display: flex;
  align-items: center;
  gap: 8px;
}

.title-icon {
  display: grid;
  width: 30px;
  height: 30px;
  place-items: center;
  border-radius: 8px;
  background: #e0f2fe;
  color: #0284c7;
  flex-shrink: 0;
}

.panel__header-title h3 {
  margin: 0;
  color: #1e293b;
  font-size: 13px;
  font-weight: 700;
  line-height: 1.2;
}

.panel__header-title p {
  margin: 2px 0 0;
  color: #64748b;
  font-size: 11px;
}

.create-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 5px 12px;
  border: 1px solid #0ea5e9;
  border-radius: 6px;
  background: #0ea5e9;
  color: #ffffff;
  font-size: 12px;
  font-weight: 700;
  cursor: pointer;
  transition: all 0.15s ease;
}

.create-btn:hover {
  background: #0284c7;
  border-color: #0284c7;
}

.create-btn--active {
  box-shadow: 0 0 0 2px rgba(14, 165, 233, 0.3);
}

.plan-list {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  padding: 10px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  scrollbar-color: #cbd5e1 transparent;
  scrollbar-width: thin;
}

.plan-item {
  width: 100%;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
  border: 1px solid #e2e8f0;
  border-radius: 10px;
  background: #f8fafc;
  cursor: pointer;
  transition: all 0.15s ease;
  contain: none;
}

.plan-item:hover {
  border-color: #cbd5e1;
  background: #f1f5f9;
}

.plan-item--active {
  border-color: #0ea5e9;
  background: #f0f9ff;
  box-shadow: 0 0 0 2px rgba(14, 165, 233, 0.2);
}

.plan-item--disabled {
  opacity: 0.85;
}

.plan-item__heading {
  display: flex;
  align-items: center;
  gap: 8px;
}

.status-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: #94a3b8;
  flex-shrink: 0;
}

.status-dot--active {
  background: #10b981;
  box-shadow: 0 0 0 2px rgba(16, 185, 129, 0.2);
}

.plan-item__title-group {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: baseline;
  gap: 8px;
}

.plan-item__title-group strong {
  color: #0f172a;
  font-size: 13px;
  font-weight: 700;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.plan-item__title-group small {
  color: #64748b;
  font-size: 11px;
  flex-shrink: 0;
}

.state-tag {
  font-size: 10px;
  padding: 2px 6px;
  border-radius: 999px;
  background: #dcfce7;
  color: #15803d;
  font-weight: 600;
  flex-shrink: 0;
}

.state-tag--paused {
  background: #f1f5f9;
  color: #64748b;
}

.plan-item__meta-grid {
  display: grid;
  grid-template-columns: minmax(0, 1.1fr) minmax(0, 0.9fr);
  gap: 6px 10px;
}

.meta-item {
  display: flex;
  align-items: center;
  gap: 5px;
  color: #475569;
  font-size: 11px;
  min-width: 0;
}

.meta-item :deep(svg) {
  color: #64748b;
  font-size: 12px;
  flex-shrink: 0;
}

.meta-item span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.plan-item__bottom {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-top: 6px;
  border-top: 1px dashed #e2e8f0;
}

.aux-summary {
  display: flex;
  align-items: center;
  gap: 4px;
  color: #64748b;
  font-size: 11px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  flex: 1;
}

.aux-summary :deep(svg) {
  font-size: 12px;
  flex-shrink: 0;
  color: #0284c7;
}

.aux-summary span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.plan-item__actions {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

.action-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 8px;
  border: 1px solid #cbd5e1;
  border-radius: 4px;
  background: #ffffff;
  color: #475569;
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
  transition: all 0.12s ease;
}

.action-btn:hover {
  border-color: #94a3b8;
  background: #f8fafc;
  color: #0f172a;
}

.action-btn--active {
  border-color: #0ea5e9;
  background: #e0f2fe;
  color: #0284c7;
}

.action-btn--run {
  border-color: #bae6fd;
  background: #f0f9ff;
  color: #0284c7;
}

.action-btn--run:hover:not(:disabled) {
  border-color: #7dd3fc;
  background: #e0f2fe;
}

.action-btn--run:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

.action-btn--danger {
  color: #ef4444;
  border-color: #fecaca;
  background: #fef2f2;
}

.action-btn--danger:hover {
  border-color: #f87171;
  background: #fee2e2;
}

.empty-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 40px 14px;
  color: #64748b;
  text-align: center;
}

.empty-state strong {
  margin-top: 8px;
  color: #334155;
  font-size: 13px;
}

.empty-state span {
  margin-top: 4px;
  font-size: 11px;
}

.empty-state button {
  margin-top: 12px;
  padding: 5px 12px;
  border: 1px solid #cbd5e1;
  border-radius: 6px;
  background: #ffffff;
  color: #0284c7;
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
}

.spin {
  animation: spin 1s linear infinite;
}

@keyframes spin {
  from { transform: rotate(0deg); }
  to { transform: rotate(360deg); }
}
</style>
