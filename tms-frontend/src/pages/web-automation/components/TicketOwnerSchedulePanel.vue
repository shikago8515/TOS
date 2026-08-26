<template>
  <div class="scheduler-entry">
    <button class="scheduler-trigger" type="button" @click="openScheduleDialog('schedule', $event)">
      <AppIcon name="calendar" />
      定时采集
      <span>自动</span>
    </button>
    <button class="scheduler-trigger scheduler-trigger--history" type="button" @click="openScheduleDialog('history', $event)">
      <AppIcon name="files" />
      历史查看
    </button>
  </div>

  <Teleport to="body">
    <Transition name="scheduler-modal">
      <div
        v-if="dialogOpen"
        class="scheduler-backdrop"
        role="presentation"
        @click.self="closeScheduleDialog"
      >
        <section
          ref="dialogElement"
          class="scheduler-dialog"
          role="dialog"
          aria-modal="true"
          aria-labelledby="ticket-owner-scheduler-title"
          tabindex="-1"
        >
          <header class="page-heading">
            <div class="page-heading__main">
              <span class="page-heading__icon"><AppIcon name="calendar" /></span>
              <div>
                <h2 id="ticket-owner-scheduler-title">{{ activeView === 'history' ? '定时统计历史' : '定时统计 Ticket 归属' }}</h2>
                <p>{{ activeView === 'history' ? '按执行时间查看结果并下载文件' : '到点自动登录 SAP，生成 Excel 并保存到历史记录' }}</p>
              </div>
            </div>
            <div class="page-heading__actions">
              <span class="server-chip"><AppIcon name="server" />服务器自动执行</span>
              <button class="button button--secondary" type="button" :disabled="loading" @click="refreshAll">
                <AppIcon name="refresh-cw" :class="{ spin: loading }" />
                更新状态
              </button>
              <button
                ref="dialogCloseButton"
                class="dialog-close"
                type="button"
                aria-label="关闭定时采集配置"
                @click="closeScheduleDialog"
              >
                <AppIcon name="x" />
              </button>
            </div>
          </header>

          <div
            class="scheduler-dialog__body"
            :class="{ 'scheduler-dialog__body--schedule': activeView === 'schedule' }"
          >
            <section class="scheduler-page">
              <nav class="scheduler-tabs" role="tablist" aria-label="定时采集视图">
                <button
                  type="button"
                  role="tab"
                  aria-controls="ticket-owner-scheduler-panel"
                  :aria-selected="activeView === 'schedule'"
                  :class="{ active: activeView === 'schedule' }"
                  @click="activeView = 'schedule'"
                >
                  <AppIcon name="calendar" />
                  定时设置
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-controls="ticket-owner-scheduler-panel"
                  :aria-selected="activeView === 'history'"
                  :class="{ active: activeView === 'history' }"
                  @click="activeView = 'history'"
                >
                  <AppIcon name="files" />
                  历史结果
                </button>
              </nav>

    <div
      id="ticket-owner-scheduler-panel"
      role="tabpanel"
      class="scheduler-view"
      :aria-label="activeView === 'history' ? '历史结果' : '计划配置'"
    >
      <div v-if="notice" class="notice" :class="`notice--${noticeTone}`">
        <AppIcon :name="noticeTone === 'warning' ? 'alert-circle' : 'check-circle'" />
        <span>{{ notice }}</span>
      </div>

      <template v-if="activeView === 'schedule'">
        <form class="schedule-builder" @submit.prevent="saveSchedule">
          <div class="schedule-builder__grid">
            <div class="schedule-builder__left">
              <section class="panel builder-card">
                <header class="builder-card__header">
                  <span><AppIcon name="calendar" /></span>
                  <div>
                    <h3>{{ editingScheduleId ? '修改定时任务' : '新建定时任务' }}</h3>
                    <p>配置账号、执行时间和报告收件人</p>
                  </div>
                </header>
                <div class="builder-card__body">
                  <label class="field">
                    <span>任务名称</span>
                    <ElInput
                      v-model="form.scheduleName"
                      class="scheduler-input"
                      maxlength="80"
                      placeholder="例如：每天早上统计 Ticket"
                      style="width: 100%"
                    />
                  </label>

                  <TicketOwnerNotificationEmailField v-model="form.notificationEmail" />

                  <label class="field">
                    <span>SAP 登录账号</span>
                    <ElSelect
                      v-model="form.accountKey"
                      class="scheduler-select"
                      filterable
                      placeholder="请选择已保存的账号"
                      popper-class="ticket-scheduler-select-popper"
                      style="width: 100%"
                    >
                      <ElOption
                        v-if="selectedAccountFallback"
                        :label="selectedAccountFallback.label"
                        :value="selectedAccountFallback.accountKey"
                      />
                      <ElOption
                        v-if="!accounts.length && !selectedAccountFallback"
                        label="请先在当前页面保存账号"
                        value=""
                        disabled
                      />
                      <ElOption
                        v-for="account in accounts"
                        :key="account.accountKey"
                        :label="friendlyAccountLabel(account.accountKey, account.username)"
                        :value="account.accountKey"
                      />
                    </ElSelect>
                  </label>

                  <TicketOwnerScheduleAuxiliaryFiles
                    :saved-files="editingScheduleAuxiliaryFiles"
                    v-model:release-files="pendingReleaseFiles"
                    v-model:factory-price-files="pendingFactoryPriceFiles"
                    @clear-saved="clearSavedAuxiliaryFiles"
                  />

                  <div class="inline-fields">
                    <label class="field">
                      <span>多久执行一次</span>
                      <ElSelect
                        v-model="form.cadence"
                        class="scheduler-select"
                        popper-class="ticket-scheduler-select-popper"
                        style="width: 100%"
                      >
                        <ElOption label="每天" value="daily" />
                        <ElOption label="每周指定日期" value="weekly" />
                        <ElOption label="按时间间隔" value="interval" />
                      </ElSelect>
                    </label>

                    <label v-if="form.cadence !== 'interval'" class="field">
                      <span>几点执行</span>
                      <ElTimePicker
                        v-model="form.runTime"
                        class="scheduler-time-picker"
                        format="HH:mm"
                        value-format="HH:mm"
                        :clearable="false"
                        :editable="false"
                        :teleported="true"
                        placeholder="请选择时间"
                        popper-class="ticket-scheduler-time-popper"
                        style="width: 100%"
                      />
                    </label>

                    <label v-else class="field">
                      <span>每隔多久</span>
                      <div class="input-with-unit">
                        <ElInputNumber
                          v-model="form.intervalMinutes"
                          class="scheduler-number"
                          :min="15"
                          :max="10080"
                          :step="15"
                          :controls="false"
                          style="width: 100%"
                        />
                        <span>分钟</span>
                      </div>
                    </label>
                  </div>

                  <div v-if="form.cadence === 'weekly'" class="weekday-field">
                    <span>每周哪几天</span>
                    <ElCheckboxGroup v-model="form.weekdays" class="weekday-options">
                      <ElCheckboxButton
                        v-for="weekday in weekdayOptions"
                        :key="weekday.value"
                        :value="weekday.value"
                      >
                        {{ weekday.label }}
                      </ElCheckboxButton>
                    </ElCheckboxGroup>
                  </div>

                  <div class="switch-row">
                    <div>
                      <strong>自动执行</strong>
                      <small>{{ form.enabled ? '保存后按上面的时间自动运行' : '只保存任务，暂不自动运行' }}</small>
                    </div>
                    <ElSwitch
                      v-model="form.enabled"
                      class="scheduler-switch"
                      inline-prompt
                      active-text="开"
                      inactive-text="关"
                    />
                  </div>

                  <p class="beijing-note"><AppIcon name="clock" /> 所有任务均按北京时间执行</p>
                </div>
              </section>
            </div>

            <aside class="schedule-builder__right">
              <section class="panel preview-card">
                <header class="builder-card__header">
                  <span><AppIcon name="eye" /></span>
                  <div>
                    <h3>本次设置预览</h3>
                    <p>创建前请确认以下信息</p>
                  </div>
                </header>
                <dl class="preview-list">
                  <div><dt>任务名称</dt><dd>{{ form.scheduleName || '尚未填写' }}</dd></div>
                  <div><dt>执行安排</dt><dd>{{ schedulePreviewFrequency }}</dd></div>
                  <div><dt>使用账号</dt><dd>{{ schedulePreviewAccount }}</dd></div>
                  <div><dt>报告邮箱</dt><dd>{{ form.notificationEmail || '尚未填写' }}</dd></div>
                  <div><dt>辅助表</dt><dd>{{ schedulePreviewAuxiliaryFiles }}</dd></div>
                  <div>
                    <dt>启用状态</dt>
                    <dd class="preview-state" :class="{ 'preview-state--paused': !form.enabled }">
                      <i />{{ form.enabled ? '创建后自动执行' : '仅保存，不执行' }}
                    </dd>
                  </div>
                </dl>
              </section>

              <section class="panel plan-panel">
                <header class="panel__header">
                  <div>
                    <h3>已创建的定时任务</h3>
                    <p>可在这里编辑、暂停或删除</p>
                  </div>
                  <span class="count-chip">{{ schedules.length }} 个</span>
                </header>

                <div v-if="!schedules.length && !loading" class="empty-state empty-state--plan">
                  <AppIcon name="calendar" />
                  <strong>还没有定时计划</strong>
                  <span>创建后会显示在这里</span>
                  <button type="button" @click="activeView = 'history'">查看历史结果</button>
                </div>

                <div v-else class="plan-list">
                  <article v-for="schedule in schedules" :key="schedule.scheduleId" class="plan-item">
                    <div class="plan-item__heading">
                      <span class="status-dot" :class="{ 'status-dot--active': schedule.enabled }" />
                      <div>
                        <strong>{{ schedule.scheduleName }}</strong>
                        <small>{{ scheduleDescription(schedule) }}</small>
                      </div>
                      <span class="state-tag" :class="{ 'state-tag--paused': !schedule.enabled }">
                        {{ schedule.enabled ? '自动执行中' : '已暂停' }}
                      </span>
                    </div>
                    <dl>
                      <div>
                        <dt>下次执行</dt>
                        <dd>{{ formatDate(schedule.nextRunAtBeijing || schedule.nextRunAt) }}</dd>
                      </div>
                      <div>
                        <dt>账号</dt>
                        <dd>{{ accountName(schedule.accountKey) }}</dd>
                      </div>
                      <div class="plan-item__email">
                        <dt>报告邮箱</dt>
                        <dd>{{ schedule.notificationEmail }}</dd>
                      </div>
                      <div class="plan-item__email">
                        <dt>辅助表</dt>
                        <dd>{{ scheduleAuxiliarySummary(schedule) }}</dd>
                      </div>
                    </dl>
                    <footer>
                      <button
                        class="run-now"
                        type="button"
                        :disabled="triggeringScheduleId === schedule.scheduleId || isScheduleRunning(schedule.scheduleId)"
                        @click="triggerScheduleNow(schedule)"
                      >
                        <AppIcon
                          :name="triggeringScheduleId === schedule.scheduleId || isScheduleRunning(schedule.scheduleId) ? 'loader' : 'zap'"
                          :class="{ spin: triggeringScheduleId === schedule.scheduleId || isScheduleRunning(schedule.scheduleId) }"
                        />
                        {{ isScheduleRunning(schedule.scheduleId) ? '执行中' : '立即触发' }}
                      </button>
                      <button type="button" @click="editSchedule(schedule)">编辑</button>
                      <button type="button" @click="toggleSchedule(schedule)">{{ schedule.enabled ? '暂停' : '启用' }}</button>
                      <button class="danger" type="button" @click="deleteSchedule(schedule)">删除</button>
                    </footer>
                  </article>
                </div>
              </section>
            </aside>
          </div>

          <footer class="scheduler-footer">
            <div>
              <button v-if="editingScheduleId" class="button button--secondary" type="button" @click="resetForm">
                放弃修改
              </button>
              <button class="button button--secondary" type="button" @click="closeScheduleDialog">取消</button>
              <button class="button button--primary" type="submit" :disabled="saving || !canSave">
                <AppIcon :name="saving ? 'loader' : 'check-circle'" :class="{ spin: saving }" />
                {{ editingScheduleId ? '保存修改' : '创建定时任务' }}
              </button>
            </div>
          </footer>
        </form>
      </template>

      <template v-else>
        <div class="metric-grid history-metrics">
          <article v-for="metric in metrics" :key="metric.label" class="metric-card">
            <span class="metric-card__icon" :class="`metric-card__icon--${metric.tone}`">
              <AppIcon :name="metric.icon" />
            </span>
            <div>
              <span>{{ metric.label }}</span>
              <strong>{{ metric.value }}</strong>
              <small>{{ metric.note }}</small>
            </div>
          </article>
        </div>

        <div class="history-layout">
          <section class="panel result-panel">
            <header class="panel__header">
              <div>
                <h3>执行记录</h3>
                <p>按计划时间从新到旧排列</p>
              </div>
              <span class="count-chip">{{ jobs.length }} 条</span>
            </header>

            <div v-if="!jobs.length && !loading" class="empty-state empty-state--history">
              <AppIcon name="files" />
              <strong>还没有执行记录</strong>
              <span>计划首次执行后，结果会显示在这里</span>
            </div>

            <div v-else class="history-list">
              <article v-for="job in jobs" :key="job.jobId" class="history-item">
                <div class="history-item__time">
                  <AppIcon name="clock" />
                  <span>{{ formatDate(job.scheduledForBeijing || job.scheduledFor) }}</span>
                  <span class="status-badge" :class="`status-badge--${statusKey(job.status)}`">
                    {{ statusLabel(job.status) }}
                  </span>
                </div>
                <div class="history-item__main">
                  <div>
                    <strong>{{ job.scheduleName || 'Ticket 归属定时任务' }}</strong>
                    <p>{{ job.message || '任务已完成。' }}</p>
                  </div>
                  <div class="history-item__numbers">
                    <span><b>{{ numberValue(job.resultSummary?.attemptedTicketCount) }}</b>处理 Ticket</span>
                    <span><b>{{ numberValue(job.resultSummary?.rowCount) }}</b>导出明细</span>
                    <span><b>{{ numberValue(job.resultSummary?.failedTicketCount) }}</b>未完成</span>
                  </div>
                </div>
                <footer class="history-item__footer">
                  <span v-if="!visibleFiles(job.files).length" class="file-pending">暂无可下载文件</span>
                  <div v-else class="file-actions">
                    <button
                      v-for="file in visibleFiles(job.files)"
                      :key="file.id"
                      type="button"
                      @click="downloadFile(file)"
                    >
                      <AppIcon name="download" />
                      {{ fileActionLabel(file) }}
                    </button>
                  </div>
                </footer>
              </article>
            </div>
          </section>

          <aside class="history-side">
            <section class="panel history-summary">
              <header class="builder-card__header">
                <span><AppIcon name="bar-chart" /></span>
                <div>
                  <h3>本页概览</h3>
                  <p>最近 {{ jobs.length }} 次定时执行</p>
                </div>
              </header>
              <div class="history-summary__body">
                <div><span>成功完成</span><strong>{{ successfulJobCount }}</strong></div>
                <div><span>部分完成</span><strong>{{ partialJobCount }}</strong></div>
                <div><span>执行失败</span><strong class="danger-text">{{ failedJobCount }}</strong></div>
              </div>
            </section>

            <section class="panel latest-card">
              <header class="builder-card__header">
                <span><AppIcon name="files" /></span>
                <div>
                  <h3>最近一次结果</h3>
                  <p>快速查看最新执行情况</p>
                </div>
              </header>
              <div v-if="latestJob" class="latest-card__body">
                <span class="status-badge" :class="`status-badge--${statusKey(latestJob.status)}`">
                  {{ statusLabel(latestJob.status) }}
                </span>
                <strong>{{ latestJob.scheduleName || 'Ticket 归属定时任务' }}</strong>
                <small>{{ formatDate(latestJob.scheduledForBeijing || latestJob.scheduledFor) }}</small>
                <dl>
                  <div><dt>导出明细</dt><dd>{{ numberValue(latestJob.resultSummary?.rowCount) }}</dd></div>
                  <div><dt>未完成</dt><dd>{{ numberValue(latestJob.resultSummary?.failedTicketCount) }}</dd></div>
                </dl>
                <div class="file-actions file-actions--column">
                  <button
                    v-for="file in visibleFiles(latestJob.files)"
                    :key="file.id"
                    type="button"
                    @click="downloadFile(file)"
                  >
                    <AppIcon name="download" />
                    {{ fileActionLabel(file) }}
                  </button>
                  <span v-if="!visibleFiles(latestJob.files).length">暂无结果文件</span>
                </div>
              </div>
              <div v-else class="empty-state empty-state--latest">
                <AppIcon name="files" />
                <span>暂无结果</span>
              </div>
            </section>

          </aside>
        </div>
      </template>
    </div>
            </section>
          </div>
        </section>
      </div>
    </Transition>
  </Teleport>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import {
  ElCheckboxButton,
  ElCheckboxGroup,
  ElInput,
  ElInputNumber,
  ElMessageBox,
  ElOption,
  ElSelect,
  ElSwitch,
  ElTimePicker,
} from 'element-plus'
import AppIcon from '../../../shared/ui/AppIcon.vue'
import TicketOwnerNotificationEmailField from './ticket-owner-scheduler/TicketOwnerNotificationEmailField.vue'
import TicketOwnerScheduleAuxiliaryFiles from './ticket-owner-scheduler/TicketOwnerScheduleAuxiliaryFiles.vue'
import {
  emptyScheduleAuxiliaryFiles,
  normalizeScheduleAuxiliaryFiles,
  type ScheduleAuxiliaryFiles,
} from './ticket-owner-scheduler/auxiliaryFiles'
import {
  DEFAULT_TICKET_OWNER_NOTIFICATION_EMAIL,
  isValidTicketOwnerNotificationEmail,
  normalizeTicketOwnerNotificationEmail,
} from './ticket-owner-scheduler/emailConfig'
import { resolveTicketOwnerSchedulerBackendTarget } from './ticket-owner-scheduler/backendTarget'
import { normalizeTicketOwnerRunTime } from './ticket-owner-scheduler/timeConfig'
import {
  readErrorMessage,
  postFormData,
  requestBackendBlob,
  requestBackendJson,
} from '../../../shared/api/backendClient'

type Account = {
  accountKey: string
  username: string
}

defineOptions({
  name: 'TicketOwnerSchedulePanel',
  inheritAttrs: false,
})

const props = withDefaults(defineProps<{
  selectedAccountKey?: string
  selectedAccountUsername?: string
  savedAccounts?: Account[]
}>(), {
  selectedAccountKey: '',
  selectedAccountUsername: '',
  savedAccounts: () => [],
})

type Schedule = {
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

type ResultFile = {
  id: number
  fileRole: string
  fileName: string
  downloadPath: string
}

type ScheduleJob = {
  jobId: string
  scheduleId: string
  scheduleName: string
  status: string
  message: string
  scheduledFor: string
  scheduledForBeijing: string
  resultSummary: Record<string, unknown>
  files: ResultFile[]
}

type ScheduleForm = {
  scheduleName: string
  accountKey: string
  cadence: 'daily' | 'weekly' | 'interval'
  runTime: string
  intervalMinutes: number
  weekdays: number[]
  enabled: boolean
  maxTicketCount: number
  detailConcurrency: number
  notificationEmail: string
}

type Metric = {
  label: string
  value: string | number
  note: string
  icon: string
  tone: 'blue' | 'green' | 'purple' | 'orange'
}

const API_ROOT = '/api/automation/ticket-owner-statistics/scheduler'
const schedulerBackendTarget = resolveTicketOwnerSchedulerBackendTarget(
  window.location.pathname,
  Boolean(window.electronAPI),
)
const dialogOpen = ref(false)
const dialogElement = ref<HTMLElement | null>(null)
const dialogCloseButton = ref<HTMLButtonElement | null>(null)
const activeView = ref<'schedule' | 'history'>('schedule')
const loading = ref(false)
const saving = ref(false)
const notice = ref('')
const noticeTone = ref<'success' | 'warning'>('success')
const editingScheduleId = ref('')
const triggeringScheduleId = ref('')
const accounts = ref<Account[]>([])
const schedules = ref<Schedule[]>([])
const jobs = ref<ScheduleJob[]>([])
const form = reactive<ScheduleForm>(defaultForm())
const pendingReleaseFiles = ref<File[]>([])
const pendingFactoryPriceFiles = ref<File[]>([])
let dialogTrigger: HTMLElement | null = null
let previousBodyOverflow = ''
let bodyScrollLocked = false
let triggeredJobPollTimer: number | null = null
let refreshPromise: Promise<boolean> | null = null
const weekdayOptions = [
  { value: 1, label: '周一' },
  { value: 2, label: '周二' },
  { value: 3, label: '周三' },
  { value: 4, label: '周四' },
  { value: 5, label: '周五' },
  { value: 6, label: '周六' },
  { value: 7, label: '周日' },
]

const notificationEmailValid = computed(() => (
  isValidTicketOwnerNotificationEmail(form.notificationEmail)
))

const canSave = computed(() => (
  Boolean(form.scheduleName.trim())
  && Boolean(form.accountKey)
  && notificationEmailValid.value
  && (form.cadence !== 'weekly' || form.weekdays.length > 0)
))

const metrics = computed<Metric[]>(() => {
  const enabled = schedules.value.filter((item) => item.enabled)
  const nextSchedule = enabled
    .filter((item) => item.nextRunAt || item.nextRunAtBeijing)
    .sort((left, right) => new Date(left.nextRunAt || left.nextRunAtBeijing).getTime()
      - new Date(right.nextRunAt || right.nextRunAtBeijing).getTime())[0]
  const latestCompleted = jobs.value.find((item) => ['success', 'partial'].includes(statusKey(item.status)))
  const failedCount = jobs.value.filter((item) => statusKey(item.status) === 'failed').length
  return [
    {
      label: '正在自动运行',
      value: enabled.length,
      note: `共 ${schedules.value.length} 个`,
      icon: 'calendar',
      tone: 'blue',
    },
    {
      label: '下次执行',
      value: nextSchedule ? formatMetricDate(nextSchedule.nextRunAtBeijing || nextSchedule.nextRunAt) : '—',
      note: nextSchedule?.scheduleName || '暂无计划',
      icon: 'clock',
      tone: 'green',
    },
    {
      label: '最近导出明细',
      value: latestCompleted ? numberValue(latestCompleted.resultSummary?.rowCount) : '—',
      note: latestCompleted ? formatMetricDate(latestCompleted.scheduledForBeijing || latestCompleted.scheduledFor) : '暂无结果',
      icon: 'files',
      tone: 'purple',
    },
    {
      label: '执行失败次数',
      value: failedCount,
      note: `最近 ${jobs.value.length} 次`,
      icon: 'alert-circle',
      tone: 'orange',
    },
  ]
})

const latestJob = computed(() => jobs.value[0] || null)
const successfulJobCount = computed(() => jobs.value.filter((item) => statusKey(item.status) === 'success').length)
const partialJobCount = computed(() => jobs.value.filter((item) => statusKey(item.status) === 'partial').length)
const failedJobCount = computed(() => jobs.value.filter((item) => statusKey(item.status) === 'failed').length)
const selectedAccountFallback = computed(() => {
  const accountKey = String(form.accountKey || props.selectedAccountKey || '').trim()
  if (!accountKey || accounts.value.some((account) => account.accountKey === accountKey)) return null
  const username = accountKey === String(props.selectedAccountKey || '').trim()
    ? props.selectedAccountUsername
    : ''
  return {
    accountKey,
    label: friendlyAccountLabel(accountKey, username),
  }
})
const schedulePreviewAccount = computed(() => {
  if (!form.accountKey) return '尚未选择账号'
  const account = accounts.value.find((item) => item.accountKey === form.accountKey)
  return friendlyAccountLabel(
    form.accountKey,
    account?.username || selectedAccountFallback.value?.label || '',
  )
})
const schedulePreviewFrequency = computed(() => {
  if (form.cadence === 'interval') return `每隔 ${form.intervalMinutes || 0} 分钟执行`
  if (form.cadence === 'daily') return `每天 ${form.runTime || '09:00'}`
  const weekdays = weekdayOptions
    .filter((item) => form.weekdays.includes(item.value))
    .map((item) => item.label.replace('周', ''))
    .join('、')
  return `每周${weekdays || '未选择日期'} ${form.runTime || '09:00'}`
})
const editingScheduleAuxiliaryFiles = computed(() => {
  const schedule = schedules.value.find((item) => item.scheduleId === editingScheduleId.value)
  return schedule?.auxiliaryFiles || emptyScheduleAuxiliaryFiles()
})
const schedulePreviewAuxiliaryFiles = computed(() => auxiliaryFilesSummary(
  editingScheduleAuxiliaryFiles.value,
  pendingReleaseFiles.value,
  pendingFactoryPriceFiles.value,
))

watch(() => props.selectedAccountKey, (accountKey) => {
  const normalized = String(accountKey || '').trim()
  if (normalized && !editingScheduleId.value) form.accountKey = normalized
})

watch(() => props.savedAccounts, (savedAccounts) => {
  accounts.value = (savedAccounts || []).map((account) => ({ ...account }))
  const selectedAccountKey = String(props.selectedAccountKey || '').trim()
  const preferredAccountKey = editingScheduleId.value
    ? form.accountKey
    : selectedAccountKey || form.accountKey
  if (accounts.value.some((account) => account.accountKey === preferredAccountKey)) {
    form.accountKey = preferredAccountKey
  } else if (selectedAccountKey) {
    form.accountKey = selectedAccountKey
  } else if (accounts.value.length) {
    form.accountKey = accounts.value[0].accountKey
  }
}, { deep: true, immediate: true })

onMounted(() => {
  window.addEventListener('keydown', handleWindowKeydown)
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', handleWindowKeydown)
  stopTriggeredJobPolling()
  unlockBodyScroll()
})

function openScheduleDialog(view: 'schedule' | 'history', event?: MouseEvent): void {
  const eventTarget = event?.currentTarget
  dialogTrigger = eventTarget instanceof HTMLElement
    ? eventTarget
    : document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null
  activeView.value = view
  if (!form.accountKey && props.selectedAccountKey) {
    form.accountKey = String(props.selectedAccountKey).trim()
  }
  if (!dialogOpen.value) lockBodyScroll()
  dialogOpen.value = true
  void nextTick(() => {
    dialogCloseButton.value?.focus({ preventScroll: true })
  })
  void refreshAll()
}

function closeScheduleDialog(): void {
  if (!dialogOpen.value) return
  dialogOpen.value = false
  stopTriggeredJobPolling()
  unlockBodyScroll()
  const restoreTarget = dialogTrigger
  dialogTrigger = null
  void nextTick(() => {
    restoreTarget?.focus({ preventScroll: true })
  })
}

function handleWindowKeydown(event: KeyboardEvent): void {
  if (!dialogOpen.value) return
  if (event.key === 'Escape') {
    if (event.defaultPrevented || hasOpenElementPlusPopup()) return
    closeScheduleDialog()
    return
  }
  if (event.key === 'Tab') trapDialogFocus(event)
}

function trapDialogFocus(event: KeyboardEvent): void {
  const root = dialogElement.value
  if (!root) return
  const activeElement = document.activeElement
  if (activeElement instanceof HTMLElement && !root.contains(activeElement)) return
  const focusable = Array.from(root.querySelectorAll<HTMLElement>(
    'button:not([disabled]), input:not([disabled]), select:not([disabled]), '
    + 'textarea:not([disabled]), a[href], details > summary, [tabindex]:not([tabindex="-1"])',
  )).filter((element) => element.offsetParent !== null)
  if (!focusable.length) {
    event.preventDefault()
    root.focus({ preventScroll: true })
    return
  }
  const first = focusable[0]
  const last = focusable[focusable.length - 1]
  if (event.shiftKey && activeElement === first) {
    event.preventDefault()
    last.focus()
  } else if (!event.shiftKey && activeElement === last) {
    event.preventDefault()
    first.focus()
  }
}

function lockBodyScroll(): void {
  if (bodyScrollLocked) return
  previousBodyOverflow = document.body.style.overflow
  document.body.style.overflow = 'hidden'
  bodyScrollLocked = true
}

function unlockBodyScroll(): void {
  if (!bodyScrollLocked) return
  document.body.style.overflow = previousBodyOverflow
  previousBodyOverflow = ''
  bodyScrollLocked = false
}

function hasOpenElementPlusPopup(): boolean {
  return Array.from(document.querySelectorAll<HTMLElement>(
    '.ticket-scheduler-select-popper, .ticket-scheduler-time-popper',
  )).some((element) => (
    element.getClientRects().length > 0
    && window.getComputedStyle(element).visibility !== 'hidden'
    && window.getComputedStyle(element).display !== 'none'
  ))
}

function refreshAll(): Promise<boolean> {
  if (refreshPromise) return refreshPromise
  refreshPromise = performRefreshAll().finally(() => {
    refreshPromise = null
  })
  return refreshPromise
}

async function performRefreshAll(): Promise<boolean> {
  loading.value = true
  notice.value = ''
  const scheduleRequest = requestBackendJson<{ schedules: Schedule[] }>({
    path: `${API_ROOT}/schedules`,
    backendTarget: schedulerBackendTarget,
  }).then((schedulePayload) => {
    schedules.value = (schedulePayload.schedules || []).map((schedule) => ({
      ...schedule,
      runTime: normalizeTicketOwnerRunTime(schedule.runTime),
      auxiliaryFiles: normalizeScheduleAuxiliaryFiles(schedule.auxiliaryFiles),
    }))
    if (!form.accountKey && props.selectedAccountKey) {
      form.accountKey = String(props.selectedAccountKey).trim()
    }
  })
  const jobRequest = requestBackendJson<{ jobs: ScheduleJob[] }>({
    path: `${API_ROOT}/jobs?limit=200`,
    backendTarget: schedulerBackendTarget,
  }).then((jobPayload) => {
    jobs.value = (jobPayload.jobs || []).sort((left, right) => (
      new Date(right.scheduledFor || 0).getTime() - new Date(left.scheduledFor || 0).getTime()
    ))
  })

  try {
    const [scheduleResult, jobResult] = await Promise.allSettled([
      scheduleRequest,
      jobRequest,
    ])
    const schedulesLoaded = scheduleResult.status === 'fulfilled'
    const jobsLoaded = jobResult.status === 'fulfilled'
    if (!schedulesLoaded && !jobsLoaded) {
      setNotice('定时统计服务暂时未连接，请稍后点击“更新状态”。', 'warning')
    } else if (!schedulesLoaded) {
      setNotice('历史结果已加载，但定时任务读取失败，请稍后更新状态。', 'warning')
    } else if (!jobsLoaded) {
      setNotice('定时任务已加载，但历史结果读取失败，请稍后更新状态。', 'warning')
    }
    return schedulesLoaded
  } finally {
    loading.value = false
  }
}

async function saveSchedule(): Promise<void> {
  if (!canSave.value || saving.value) return
  saving.value = true
  notice.value = ''
  try {
    const wasEditing = Boolean(editingScheduleId.value)
    const path = wasEditing
      ? `${API_ROOT}/schedules/${encodeURIComponent(editingScheduleId.value)}`
      : `${API_ROOT}/schedules`
    const response = await requestBackendJson<{ schedule: Schedule }>({
      method: wasEditing ? 'PUT' : 'POST',
      path,
      backendTarget: schedulerBackendTarget,
      body: {
        scheduleName: form.scheduleName,
        accountKey: form.accountKey,
        cadence: form.cadence,
        runTime: normalizeTicketOwnerRunTime(form.runTime),
        intervalMinutes: form.intervalMinutes,
        weekdays: form.weekdays,
        timezone: 'Asia/Shanghai',
        enabled: form.enabled,
        maxTicketCount: form.maxTicketCount,
        detailConcurrency: form.detailConcurrency,
        requestFirst: true,
        notificationEmail: normalizeTicketOwnerNotificationEmail(form.notificationEmail),
        options: {},
      },
    })
    const scheduleId = String(response.schedule?.scheduleId || editingScheduleId.value).trim()
    if (!scheduleId) throw new Error('计划已保存，但没有返回任务编号，无法保存辅助表。')
    editingScheduleId.value = scheduleId
    const uploadedFileCount = await uploadPendingAuxiliaryFiles(scheduleId)
    const successMessage = wasEditing ? '计划已更新。' : '计划已创建。'
    resetForm()
    if (await refreshAll()) {
      setNotice(
        uploadedFileCount > 0
          ? `${successMessage.replace('。', '')}，已保存 ${uploadedFileCount} 个辅助表文件。`
          : successMessage,
        'success',
      )
    }
  } catch (error) {
    await refreshAll()
    setNotice(readErrorMessage(error, '保存计划或辅助表失败。已保存的内容不会丢失，可直接重试。'), 'warning')
  } finally {
    saving.value = false
  }
}

async function triggerScheduleNow(schedule: Schedule): Promise<void> {
  if (triggeringScheduleId.value || isScheduleRunning(schedule.scheduleId)) {
    activeView.value = 'history'
    setNotice('该任务已经在执行，请在历史结果中查看进度。', 'success')
    return
  }
  triggeringScheduleId.value = schedule.scheduleId
  notice.value = ''
  try {
    const payload = await requestBackendJson<{ job: ScheduleJob; message?: string }>({
      method: 'POST',
      path: `${API_ROOT}/schedules/${encodeURIComponent(schedule.scheduleId)}/run-now`,
      backendTarget: schedulerBackendTarget,
    })
    activeView.value = 'history'
    await refreshAll()
    setNotice(payload.message || '已提交立即执行，服务器将在一分钟内开始采集。', 'success')
    startTriggeredJobPolling(payload.job?.jobId || '')
  } catch (error) {
    setNotice(readErrorMessage(error, '立即触发失败。'), 'warning')
  } finally {
    triggeringScheduleId.value = ''
  }
}

function isScheduleRunning(scheduleId: string): boolean {
  return jobs.value.some((job) => (
    job.scheduleId === scheduleId
    && ['queued', 'claimed', 'running', 'finalizing'].includes(statusKey(job.status))
  ))
}

function startTriggeredJobPolling(jobId: string): void {
  stopTriggeredJobPolling()
  if (!jobId) return
  const poll = async (): Promise<void> => {
    if (!dialogOpen.value) return
    await refreshAll()
    const job = jobs.value.find((item) => item.jobId === jobId)
    if (job && ['success', 'partial', 'failed', 'interrupted'].includes(statusKey(job.status))) {
      setNotice(
        ['success', 'partial'].includes(statusKey(job.status))
          ? '服务器采集已完成，可在历史结果中下载文件。'
          : (job.message || '服务器采集失败，请查看历史结果。'),
        ['success', 'partial'].includes(statusKey(job.status)) ? 'success' : 'warning',
      )
      return
    }
    triggeredJobPollTimer = window.setTimeout(() => {
      void poll()
    }, 5000)
  }
  triggeredJobPollTimer = window.setTimeout(() => {
    void poll()
  }, 2000)
}

function stopTriggeredJobPolling(): void {
  if (triggeredJobPollTimer === null) return
  window.clearTimeout(triggeredJobPollTimer)
  triggeredJobPollTimer = null
}

function editSchedule(schedule: Schedule): void {
  editingScheduleId.value = schedule.scheduleId
  pendingReleaseFiles.value = []
  pendingFactoryPriceFiles.value = []
  Object.assign(form, {
    scheduleName: schedule.scheduleName,
    accountKey: schedule.accountKey,
    cadence: schedule.cadence,
    runTime: normalizeTicketOwnerRunTime(schedule.runTime),
    intervalMinutes: schedule.intervalMinutes || 60,
    weekdays: [...(schedule.weekdays || [1, 2, 3, 4, 5])],
    enabled: schedule.enabled,
    maxTicketCount: schedule.maxTicketCount ?? 0,
    detailConcurrency: schedule.detailConcurrency || 6,
    notificationEmail: schedule.notificationEmail || DEFAULT_TICKET_OWNER_NOTIFICATION_EMAIL,
  })
}

async function toggleSchedule(schedule: Schedule): Promise<void> {
  editSchedule(schedule)
  form.enabled = !schedule.enabled
  await saveSchedule()
}

async function deleteSchedule(schedule: Schedule): Promise<void> {
  try {
    await ElMessageBox.confirm(
      `确认删除“${schedule.scheduleName}”吗？历史结果会保留。`,
      '删除计划',
      {
        confirmButtonText: '删除',
        cancelButtonText: '取消',
        type: 'warning',
      },
    )
  } catch {
    return
  }
  try {
    await requestBackendJson({
      method: 'DELETE',
      path: `${API_ROOT}/schedules/${encodeURIComponent(schedule.scheduleId)}`,
      backendTarget: schedulerBackendTarget,
    })
    if (editingScheduleId.value === schedule.scheduleId) resetForm()
    if (await refreshAll()) setNotice('计划已删除。', 'success')
  } catch (error) {
    setNotice(readErrorMessage(error, '删除计划失败。'), 'warning')
  }
}

function resetForm(): void {
  editingScheduleId.value = ''
  pendingReleaseFiles.value = []
  pendingFactoryPriceFiles.value = []
  const accountKey = form.accountKey || accounts.value[0]?.accountKey || ''
  Object.assign(form, defaultForm(), { accountKey })
}

async function uploadPendingAuxiliaryFiles(scheduleId: string): Promise<number> {
  let uploadedFileCount = 0
  if (pendingReleaseFiles.value.length) {
    await uploadScheduleAuxiliaryFileSet(scheduleId, 'release', pendingReleaseFiles.value)
    uploadedFileCount += pendingReleaseFiles.value.length
    pendingReleaseFiles.value = []
  }
  if (pendingFactoryPriceFiles.value.length) {
    await uploadScheduleAuxiliaryFileSet(scheduleId, 'factory-price', pendingFactoryPriceFiles.value)
    uploadedFileCount += pendingFactoryPriceFiles.value.length
    pendingFactoryPriceFiles.value = []
  }
  return uploadedFileCount
}

async function uploadScheduleAuxiliaryFileSet(
  scheduleId: string,
  fileType: 'release' | 'factory-price',
  files: File[],
): Promise<void> {
  const formData = new FormData()
  files.forEach((file) => formData.append('files', file, file.name))
  await postFormData({
    path: `${API_ROOT}/schedules/${encodeURIComponent(scheduleId)}/auxiliary-files/${fileType}`,
    formData,
    backendTarget: schedulerBackendTarget,
  })
}

async function clearSavedAuxiliaryFiles(fileType: 'release' | 'factoryPrice'): Promise<void> {
  const scheduleId = editingScheduleId.value
  if (!scheduleId) return
  const label = fileType === 'release' ? 'Release / Unrelease 表' : 'Factory Price 表'
  try {
    await ElMessageBox.confirm(
      `确认移除该定时任务已保存的 ${label} 吗？后续采集仍会继续，但对应补全字段将保持为空。`,
      '移除辅助表',
      {
        confirmButtonText: '移除',
        cancelButtonText: '取消',
        type: 'warning',
      },
    )
  } catch {
    return
  }
  try {
    const endpointType = fileType === 'release' ? 'release' : 'factory-price'
    const response = await requestBackendJson<{ schedule: Schedule }>({
      method: 'DELETE',
      path: `${API_ROOT}/schedules/${encodeURIComponent(scheduleId)}/auxiliary-files/${endpointType}`,
      backendTarget: schedulerBackendTarget,
    })
    const updatedSchedule = {
      ...response.schedule,
      runTime: normalizeTicketOwnerRunTime(response.schedule.runTime),
      auxiliaryFiles: normalizeScheduleAuxiliaryFiles(response.schedule.auxiliaryFiles),
    }
    schedules.value = schedules.value.map((schedule) => (
      schedule.scheduleId === scheduleId ? updatedSchedule : schedule
    ))
    setNotice(`${label} 已移除，其他定时设置未改变。`, 'success')
  } catch (error) {
    setNotice(readErrorMessage(error, `移除 ${label} 失败。`), 'warning')
  }
}

async function downloadFile(file: ResultFile): Promise<void> {
  if (!file.downloadPath) return
  try {
    const blob = await requestBackendBlob(file.downloadPath, schedulerBackendTarget)
    const objectUrl = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = objectUrl
    anchor.download = file.fileName || fileLabel(file)
    document.body.append(anchor)
    anchor.click()
    anchor.remove()
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1500)
  } catch (error) {
    setNotice(readErrorMessage(error, '下载结果文件失败。'), 'warning')
  }
}

function visibleFiles(files: ResultFile[] | undefined): ResultFile[] {
  return (files || []).filter((file) => ['result_excel', 'result_json'].includes(file.fileRole))
}

function fileLabel(file: ResultFile): string {
  if (file.fileRole === 'result_excel') return 'Excel'
  if (file.fileRole === 'result_json') return 'JSON'
  return file.fileName || '文件'
}

function fileActionLabel(file: ResultFile): string {
  if (file.fileRole === 'result_excel') return '下载 Excel'
  if (file.fileRole === 'result_json') return '原始数据'
  return file.fileName || '下载文件'
}

function scheduleDescription(schedule: Schedule): string {
  if (schedule.cadence === 'interval') return `每 ${schedule.intervalMinutes} 分钟`
  if (schedule.cadence === 'daily') return `每天 ${schedule.runTime}`
  const labels = weekdayOptions
    .filter((item) => schedule.weekdays.includes(item.value))
    .map((item) => item.label)
    .join('、')
  return `${labels || '未选择日期'} ${schedule.runTime}`
}

function scheduleAuxiliarySummary(schedule: Schedule): string {
  return auxiliaryFilesSummary(normalizeScheduleAuxiliaryFiles(schedule.auxiliaryFiles))
}

function auxiliaryFilesSummary(
  savedFiles: ScheduleAuxiliaryFiles,
  pendingRelease: File[] = [],
  pendingFactoryPrice: File[] = [],
): string {
  const releaseCount = pendingRelease.length || savedFiles.release.length
  const factoryPriceCount = pendingFactoryPrice.length || savedFiles.factoryPrice.length
  if (!releaseCount && !factoryPriceCount) return '未配置（不影响采集）'
  const parts: string[] = []
  if (releaseCount) parts.push(`Release ${releaseCount} 个`)
  if (factoryPriceCount) parts.push(`Factory Price ${factoryPriceCount} 个`)
  return `${parts.join('，')}（每次自动复用）`
}

function accountName(accountKey: string): string {
  const account = accounts.value.find((item) => item.accountKey === accountKey)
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

function statusLabel(status: string): string {
  const labels: Record<string, string> = {
    queued: '等待执行',
    claimed: '等待开始',
    running: '正在采集',
    finalizing: '正在保存结果',
    success: '已完成',
    partial: '部分完成',
    failed: '执行失败',
    interrupted: '执行中断',
  }
  return labels[statusKey(status)] || status || '—'
}

function statusKey(status: string): string {
  const normalized = String(status || '').toLowerCase()
  return ['queued', 'claimed', 'running', 'finalizing', 'success', 'partial', 'failed', 'interrupted'].includes(normalized)
    ? normalized
    : 'claimed'
}

function formatDate(value?: string): string {
  if (!value) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return date.toLocaleString('zh-CN', {
    hour12: false,
    timeZone: 'Asia/Shanghai',
  })
}

function formatMetricDate(value?: string): string {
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

function numberValue(value: unknown): number {
  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 0
}

function setNotice(message: string, tone: 'success' | 'warning'): void {
  notice.value = message
  noticeTone.value = tone
}

function defaultForm(): ScheduleForm {
  return {
    scheduleName: 'Ticket 归属定时任务',
    accountKey: '',
    cadence: 'daily',
    runTime: '09:00',
    intervalMinutes: 60,
    weekdays: [1, 2, 3, 4, 5],
    enabled: true,
    maxTicketCount: 0,
    detailConcurrency: 6,
    notificationEmail: DEFAULT_TICKET_OWNER_NOTIFICATION_EMAIL,
  }
}
</script>

<style scoped>
.scheduler-entry {
  display: flex;
  gap: 6px;
  margin-left: auto;
}

.scheduler-trigger {
  display: inline-flex;
  height: 30px;
  gap: 6px;
  align-items: center;
  border: 1px solid #bae6fd;
  border-radius: 9px;
  background: #f0f9ff;
  padding: 0 10px;
  color: #0369a1;
  cursor: pointer;
  font-size: 11px;
  font-weight: 800;
  transition: 0.18s ease;
  white-space: nowrap;
}

.scheduler-trigger:hover {
  border-color: #7dd3fc;
  background: #e0f2fe;
  transform: translateY(-1px);
}

.scheduler-trigger:focus-visible,
.dialog-close:focus-visible,
.button:focus-visible,
.plan-item footer button:focus-visible,
.file-actions button:focus-visible {
  outline: 0;
  box-shadow: 0 0 0 3px rgba(14, 165, 233, 0.2);
}

.scheduler-trigger > span {
  border-radius: 999px;
  background: #fff;
  padding: 2px 5px;
  color: #0284c7;
  font-size: 9px;
  letter-spacing: 0.03em;
}

.scheduler-trigger--history {
  border-color: #dbe3ed;
  background: #fff;
  color: #526174;
}

.scheduler-trigger--history:hover {
  border-color: #bae6fd;
  background: #f8fcff;
  color: #0369a1;
}

.scheduler-backdrop {
  position: fixed;
  z-index: 1850;
  inset: 0;
  display: grid;
  place-items: center;
  background: rgba(15, 23, 42, 0.46);
  padding: 24px;
  backdrop-filter: blur(5px);
}

.scheduler-dialog {
  --scheduler-text: #1e293b;
  --scheduler-muted: #7c8db5;
  --scheduler-line: #e2e8f0;
  --scheduler-surface: #ffffff;
  --scheduler-soft: #f8fafc;
  --scheduler-blue: #0ea5e9;
  display: flex;
  width: min(1400px, calc(100vw - 48px));
  height: calc(100vh - 40px);
  max-height: calc(100vh - 40px);
  flex-direction: column;
  overflow: hidden;
  border: 1px solid rgba(226, 232, 240, 0.95);
  border-top: 4px solid var(--scheduler-blue);
  border-radius: 18px;
  background: #fff;
  color: var(--scheduler-text);
  box-shadow: 0 30px 90px rgba(15, 23, 42, 0.3);
}

.scheduler-dialog:focus {
  outline: none;
}

.scheduler-dialog__body {
  flex: 1 1 auto;
  min-height: 0;
  overflow: hidden;
  overscroll-behavior: contain;
  background:
    radial-gradient(circle at 100% 0, rgba(14, 165, 233, 0.055), transparent 28%),
    #f6f8fb;
  padding: 18px;
  scrollbar-color: #cbd5e1 transparent;
  scrollbar-width: thin;
}

.scheduler-page {
  --scheduler-text: var(--ink, #1e293b);
  --scheduler-muted: var(--mu, #7c8db5);
  --scheduler-line: var(--br, #e2e8f0);
  --scheduler-surface: var(--card, #ffffff);
  --scheduler-soft: var(--surface-muted, #f8fafc);
  --scheduler-blue: var(--a, #0ea5e9);
  display: grid;
  height: 100%;
  gap: 14px;
  grid-template-rows: auto minmax(0, 1fr);
  min-width: 0;
  min-height: 0;
  color: var(--scheduler-text);
}

.scheduler-view {
  display: flex;
  min-height: 0;
  flex-direction: column;
  gap: 14px;
  min-width: 0;
  overflow: hidden;
}

.setup-steps {
  display: grid;
  margin: 0;
  padding: 0;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  list-style: none;
}

.setup-steps li {
  position: relative;
  display: flex;
  min-width: 0;
  gap: 8px;
  align-items: center;
  color: #718096;
  font-size: 12px;
  font-weight: 700;
}

.setup-steps li:not(:last-child)::after {
  height: 1px;
  flex: 1;
  margin: 0 14px;
  background: #dbe4ee;
  content: "";
}

.setup-steps b {
  display: grid;
  width: 25px;
  height: 25px;
  flex: 0 0 auto;
  place-items: center;
  border: 1px solid #d8e1eb;
  border-radius: 50%;
  background: #fff;
  color: #526174;
  font-size: 11px;
}

.setup-steps li.active {
  color: #0284c7;
}

.setup-steps li.active b {
  border-color: #0ea5e9;
  background: #0ea5e9;
  color: #fff;
  box-shadow: 0 0 0 4px rgba(14, 165, 233, 0.1);
}

.schedule-builder {
  display: grid;
  min-height: 0;
  flex: 1 1 auto;
  gap: 14px;
  grid-template-rows: minmax(0, 1fr) auto;
  overflow: hidden;
}

.schedule-builder__grid {
  display: grid;
  min-height: 0;
  grid-template-columns: minmax(430px, 1.28fr) minmax(300px, 0.72fr);
  gap: 14px;
  align-items: stretch;
  overflow: hidden;
}

.schedule-builder__left,
.schedule-builder__right {
  display: grid;
  min-width: 0;
  min-height: 0;
  gap: 14px;
  align-content: start;
}

.schedule-builder__left {
  grid-template-rows: minmax(0, 1fr);
  align-content: stretch;
  overflow: hidden;
}

.schedule-builder__left .builder-card {
  display: flex;
  min-height: 0;
  flex-direction: column;
  align-self: stretch;
}

.schedule-builder__left .builder-card__body {
  min-height: 0;
  overflow: auto;
  scrollbar-color: #cbd5e1 transparent;
  scrollbar-width: thin;
}

.scheduler-dialog__body--schedule {
  padding-bottom: 0;
}

.schedule-builder__right {
  grid-template-rows: auto minmax(0, 1fr);
  align-content: stretch;
  min-height: 0;
  overflow: hidden;
  contain: size;
}

.builder-card__header {
  display: flex;
  min-height: 58px;
  gap: 10px;
  align-items: center;
  border-bottom: 1px solid #edf1f5;
  padding: 12px 15px;
}

.builder-card__header > span {
  display: grid;
  width: 30px;
  height: 30px;
  flex: 0 0 auto;
  place-items: center;
  border-radius: 8px;
  background: #e9f7fd;
  color: #0284c7;
}

.builder-card__header h3 {
  margin: 0;
  font-size: 14px;
}

.builder-card__header p {
  margin: 2px 0 0;
  color: var(--scheduler-muted);
  font-size: 10px;
  line-height: 1.4;
}

.builder-card__body {
  display: grid;
  gap: 14px;
  padding: 14px 15px 16px;
}

.beijing-note {
  display: inline-flex;
  gap: 6px;
  align-items: center;
  margin: 0;
  color: #8491a3;
  font-size: 10px;
}

.beijing-note :deep(svg) {
  color: #0ea5e9;
}

.field {
  display: block;
  min-width: 0;
}

.field > span {
  display: flex;
  justify-content: space-between;
}

.field > span small {
  color: #a0aaba;
  font-size: 10px;
  font-weight: 500;
}

.field-help {
  display: block;
  margin-top: 6px;
  color: #8b97a8;
  font-size: 10px;
  line-height: 1.5;
}

.switch-row {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  align-items: center;
  border-block: 1px solid #edf1f5;
  padding: 11px 0;
}

.switch-row > div {
  min-width: 0;
}

.switch-row strong,
.switch-row small {
  display: block;
}

.switch-row strong {
  color: #4f5d70;
  font-size: 12px;
}

.switch-row small {
  margin-top: 2px;
  color: #97a2b2;
  font-size: 10px;
}

.inline-fields {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
  align-items: start;
}

.inline-fields > .field {
  display: grid;
  grid-template-rows: 18px 40px;
  gap: 6px;
  align-content: start;
}

.inline-fields > .field > span {
  align-items: center;
  margin-bottom: 0;
  line-height: 18px;
}

.input-with-unit {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  height: 40px;
  box-sizing: border-box;
  overflow: hidden;
  border: 1px solid #d8dee8;
  border-radius: 8px;
  background: #fff;
}

.input-with-unit:focus-within {
  border-color: var(--scheduler-blue);
  box-shadow: 0 0 0 3px rgba(14, 165, 233, 0.1);
}

.input-with-unit input {
  border: 0;
  box-shadow: none !important;
}

.input-with-unit .scheduler-number :deep(.el-input__wrapper),
.input-with-unit .scheduler-number :deep(.el-input__wrapper:hover),
.input-with-unit .scheduler-number :deep(.el-input__wrapper.is-focus) {
  border-radius: 0;
  background: transparent;
  box-shadow: none;
}

.input-with-unit > span {
  display: grid;
  min-width: 42px;
  place-items: center;
  border-left: 1px solid #e2e8f0;
  background: #f8fafc;
  color: #708094;
  font-size: 11px;
}

.timezone-row {
  display: grid;
  grid-template-columns: auto auto 1fr;
  gap: 7px;
  align-items: center;
  border-radius: 8px;
  background: #f7f9fc;
  padding: 9px 10px;
  color: #7c899b;
  font-size: 11px;
}

.timezone-row :deep(svg) {
  color: #0ea5e9;
}

.timezone-row strong {
  justify-self: end;
  color: #4c5a6d;
  font-weight: 600;
}

.collection-card {
  min-height: 100%;
}

.collection-card__body {
  align-content: start;
}

.collection-visual {
  display: grid;
  min-height: 150px;
  place-content: center;
  justify-items: center;
  border: 1px dashed #cfdae7;
  border-radius: 12px;
  background:
    radial-gradient(circle at 50% 25%, rgba(14, 165, 233, 0.08), transparent 45%),
    #fbfdff;
  padding: 18px;
  text-align: center;
}

.collection-visual > span {
  display: grid;
  width: 52px;
  height: 52px;
  margin-bottom: 10px;
  place-items: center;
  border-radius: 15px;
  background: linear-gradient(145deg, #e0f4fc, #eef8f5);
  color: #1598c5;
  font-size: 24px;
  box-shadow: 0 8px 24px rgba(14, 165, 233, 0.12);
}

.collection-visual strong {
  color: #334155;
  font-size: 14px;
}

.collection-visual p {
  max-width: 290px;
  margin: 5px 0 0;
  color: #8a97a9;
  font-size: 10px;
  line-height: 1.55;
}

.collection-points {
  display: grid;
  gap: 8px;
}

.collection-points > div {
  display: flex;
  gap: 9px;
  align-items: flex-start;
  border: 1px solid #e8edf3;
  border-radius: 9px;
  padding: 9px 10px;
  background: #fff;
}

.collection-points > div > :deep(svg) {
  flex: 0 0 auto;
  margin-top: 2px;
  color: #22a76f;
}

.collection-points span,
.collection-points strong,
.collection-points small {
  display: block;
}

.collection-points strong {
  color: #526174;
  font-size: 11px;
}

.collection-points small {
  margin-top: 2px;
  color: #95a0af;
  font-size: 10px;
  line-height: 1.45;
}

.collection-limit {
  border-top: 1px solid #edf1f5;
  padding-top: 12px;
}

.collection-card .advanced-fields {
  margin: 0;
}

.collection-card .advanced-fields .field {
  padding-top: 12px;
}

.preview-card {
  min-height: 262px;
}

.preview-list {
  display: grid;
  gap: 0;
  margin: 0;
  padding: 7px 15px 12px;
}

.preview-list > div {
  display: grid;
  min-width: 0;
  grid-template-columns: 82px minmax(0, 1fr);
  gap: 8px;
  align-items: start;
  border-bottom: 1px dashed #e8edf3;
  padding: 9px 0;
}

.preview-list > div:last-child {
  border-bottom: 0;
}

.preview-list dt {
  color: #8995a5;
  font-size: 10px;
}

.preview-list dd {
  overflow-wrap: anywhere;
  margin: 0;
  color: #445268;
  font-size: 11px;
  font-weight: 600;
  text-align: right;
}

.preview-state {
  color: #2f9a5d !important;
}

.preview-state i {
  display: inline-block;
  width: 6px;
  height: 6px;
  margin-right: 5px;
  border-radius: 50%;
  background: currentColor;
  vertical-align: 1px;
}

.preview-state--paused {
  color: #8590a0 !important;
}

.count-chip {
  border-radius: 999px;
  background: #e8f5fc;
  padding: 4px 8px;
  color: #0284c7;
  font-size: 10px;
  font-weight: 700;
  white-space: nowrap;
}

.schedule-builder__right .plan-panel {
  display: flex;
  min-height: 0;
  flex-direction: column;
  align-self: stretch;
  overflow: hidden;
}

.schedule-builder__right .plan-list {
  width: 100%;
  min-height: 0;
  max-height: none;
  flex: 1 1 auto;
  box-sizing: border-box;
}

.schedule-builder__right .plan-panel > .empty-state--plan {
  flex: 1 1 auto;
}

.empty-state--plan {
  min-height: 168px;
}

.empty-state strong,
.empty-state span {
  display: block;
}

.empty-state strong {
  color: #687487;
  font-size: 12px;
}

.empty-state button {
  border: 1px solid #d7e1eb;
  border-radius: 8px;
  background: #fff;
  padding: 7px 11px;
  color: #526174;
  cursor: pointer;
  font-size: 10px;
}

.scheduler-footer {
  position: relative;
  z-index: 3;
  bottom: auto;
  display: flex;
  box-sizing: border-box;
  justify-content: flex-end;
  gap: 16px;
  align-items: center;
  margin: 0 -18px;
  border-top: 1px solid #e3e9ef;
  background: rgba(255, 255, 255, 0.96);
  padding: 12px 18px 16px;
  box-shadow: 0 -8px 24px rgba(15, 23, 42, 0.04);
  backdrop-filter: blur(10px);
}

.scheduler-footer > span {
  display: inline-flex;
  gap: 6px;
  align-items: center;
  color: #7e8a9c;
  font-size: 10px;
}

.scheduler-footer > span :deep(svg) {
  color: #0ea5e9;
}

.scheduler-footer > div {
  display: flex;
  gap: 8px;
}

.scheduler-footer .button {
  min-width: 96px;
}

.history-layout {
  display: grid;
  min-height: 0;
  flex: 1 1 auto;
  grid-template-columns: minmax(430px, 1.28fr) minmax(300px, 0.72fr);
  gap: 14px;
  align-items: stretch;
  overflow: hidden;
}

.history-side {
  display: grid;
  min-height: 0;
  gap: 14px;
  align-content: start;
  overflow: auto;
}

.history-summary__body {
  display: grid;
  gap: 8px;
  padding: 12px 15px 15px;
}

.history-summary__body > div {
  display: flex;
  justify-content: space-between;
  align-items: center;
  border-radius: 8px;
  background: #f7f9fc;
  padding: 9px 10px;
}

.history-summary__body span {
  color: #718096;
  font-size: 10px;
}

.history-summary__body strong {
  color: #334155;
  font-size: 15px;
}

.danger-text {
  color: #d3545b !important;
}

.history-list {
  display: grid;
  min-height: 0;
  max-height: none;
  gap: 10px;
  overflow: auto;
  padding: 14px 16px;
  scrollbar-color: #cbd5e1 transparent;
  scrollbar-width: thin;
}

.history-item {
  position: relative;
  border: 1px solid #e4eaf1;
  border-left: 3px solid #e4eaf1;
  border-radius: 10px;
  background: #fff;
  padding: 14px 16px;
  transition: 0.18s ease;
}

.history-item:hover {
  border-color: #c9e6f4;
  border-left-color: #7dd3fc;
  box-shadow: 0 6px 20px rgba(14, 116, 144, 0.08);
  transform: translateY(-1px);
}

.history-item__time,
.history-item__main,
.history-item__footer {
  display: flex;
  align-items: center;
}

.history-item__time {
  gap: 6px;
  color: #8591a2;
  font-size: 10px;
}

.history-item__time > :deep(svg) {
  color: #0ea5e9;
}

.history-item__time .status-badge {
  margin-left: auto;
}

.history-item__main {
  justify-content: space-between;
  gap: 14px;
  margin-top: 9px;
}

.history-item__main > div:first-child {
  min-width: 0;
}

.history-item__main strong {
  display: block;
  overflow: hidden;
  color: #3e4b60;
  font-size: 12px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.history-item__main p {
  display: -webkit-box;
  overflow: hidden;
  margin: 3px 0 0;
  color: #909bab;
  font-size: 10px;
  line-height: 1.45;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
}

.history-item__numbers {
  display: flex;
  flex: 0 0 auto;
  gap: 7px;
}

.history-item__numbers span {
  min-width: 58px;
  border-radius: 8px;
  background: #f6f9fc;
  padding: 6px 8px;
  color: #8b97a8;
  font-size: 9px;
  text-align: center;
}

.history-item__numbers b {
  display: block;
  margin-bottom: 1px;
  color: #334155;
  font-size: 14px;
}

.history-item__footer {
  justify-content: flex-end;
  margin-top: 10px;
  border-top: 1px dashed #e7edf3;
  padding-top: 9px;
}

.file-pending {
  color: #a0aaba;
  font-size: 10px;
}

.latest-card {
  min-height: 270px;
}

.latest-card__body {
  display: grid;
  gap: 8px;
  padding: 14px 15px;
}

.latest-card__body > strong {
  overflow: hidden;
  margin-top: 3px;
  color: #3f4d62;
  font-size: 12px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.latest-card__body > small {
  color: #929eae;
  font-size: 10px;
}

.latest-card__body dl {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
  margin: 6px 0;
}

.latest-card__body dl > div {
  border-radius: 8px;
  background: #f6f9fc;
  padding: 9px;
  text-align: center;
}

.latest-card__body dt {
  color: #8c98a9;
  font-size: 9px;
}

.latest-card__body dd {
  margin: 2px 0 0;
  color: #334155;
  font-size: 16px;
  font-weight: 700;
}

.file-actions--column {
  display: grid;
}

.file-actions--column button {
  justify-content: center;
}

.empty-state--latest {
  min-height: 200px;
  place-content: center;
  gap: 10px;
}

.empty-state--latest :deep(svg) {
  width: 40px;
  height: 40px;
  color: #dce3ed;
}

.empty-state--latest span {
  color: #94a3b8;
  font-size: 12px;
  font-weight: 600;
}

.scheduler-tabs {
  display: inline-flex;
  width: max-content;
  gap: 4px;
  border: 1px solid #dfe6ee;
  border-radius: 10px;
  background: #eef2f7;
  padding: 4px;
}

.scheduler-tabs button {
  display: inline-flex;
  height: 32px;
  gap: 6px;
  align-items: center;
  border: 0;
  border-radius: 7px;
  background: transparent;
  padding: 0 12px;
  color: #64748b;
  cursor: pointer;
  font-size: 11px;
  font-weight: 700;
  outline: none;
  transition: 0.16s ease;
}

.scheduler-tabs button.active {
  background: #fff;
  color: #0284c7;
  box-shadow: 0 2px 7px rgba(15, 23, 42, 0.08);
}

.scheduler-tabs button:focus-visible {
  box-shadow: 0 0 0 3px rgba(14, 165, 233, 0.18);
}

.page-heading,
.page-heading__main,
.page-heading__actions,
.panel__header,
.form-actions,
.plan-item__heading,
.plan-item footer,
.file-actions {
  display: flex;
  align-items: center;
}

.page-heading {
  justify-content: space-between;
  gap: 16px;
  flex: 0 0 auto;
  border-bottom: 1px solid #e8edf3;
  background: linear-gradient(135deg, #ffffff 62%, #f0f9ff);
  padding: 16px 20px;
}

.page-heading__main {
  gap: 12px;
}

.page-heading__actions {
  gap: 8px;
}

.page-heading__icon {
  display: grid;
  width: 44px;
  height: 44px;
  place-items: center;
  border-radius: 12px;
  border: 1px solid rgba(255, 255, 255, 0.4);
  background: linear-gradient(135deg, var(--scheduler-blue, #0ea5e9), #0284c7);
  color: #fff;
  line-height: 1;
  box-shadow: 0 5px 16px rgba(14, 165, 233, 0.25);
}

.page-heading__icon :deep(.app-icon) {
  width: 22px;
  height: 22px;
  display: block;
}

.page-heading h2,
.panel h3 {
  margin: 0;
}

.page-heading h2 {
  font-size: 20px;
  font-weight: 700;
  line-height: 1.3;
}

.page-heading p,
.panel__header p,
.metric-card small,
.plan-item small,
.result-table small {
  margin: 0;
  color: var(--scheduler-muted);
}

.page-heading p {
  margin-top: 2px;
  font-size: 13px;
}

.server-chip {
  display: inline-flex;
  height: 32px;
  gap: 6px;
  align-items: center;
  border: 1px solid #bae6fd;
  border-radius: 999px;
  background: #f0f9ff;
  padding: 0 11px;
  color: #0369a1;
  font-size: 11px;
  font-weight: 700;
  white-space: nowrap;
}

.dialog-close {
  display: grid;
  width: 34px;
  height: 34px;
  place-items: center;
  border: 0;
  border-radius: 9px;
  background: #f1f5f9;
  color: #64748b;
  cursor: pointer;
}

.dialog-close:hover {
  background: #e2e8f0;
  color: #0f172a;
}

.notice {
  display: flex;
  gap: 8px;
  align-items: flex-start;
  border: 1px solid transparent;
  border-radius: 10px;
  padding: 10px 13px;
  font-size: 13px;
  line-height: 1.55;
}

.notice > :deep(.app-icon) {
  flex: 0 0 auto;
  margin-top: 2px;
}

.notice--success {
  border-color: #ccebd8;
  background: #effaf3;
  color: #267a45;
}

.notice--warning {
  border-color: #f1d6ad;
  background: #fff8ec;
  color: #9b6417;
}

.metric-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 14px;
}

.metric-card {
  display: flex;
  min-height: 88px;
  gap: 13px;
  align-items: center;
  border: 1px solid var(--scheduler-line);
  border-radius: 12px;
  background: var(--scheduler-surface);
  padding: 16px 18px;
  box-shadow: 0 2px 9px rgba(30, 52, 77, 0.035);
  transition: transform 0.18s ease, box-shadow 0.18s ease, border-color 0.18s ease;
}

.metric-card:hover {
  transform: translateY(-2px);
  box-shadow: 0 8px 24px rgba(30, 52, 77, 0.08);
  border-color: #cbd5e1;
}

.metric-card__icon {
  display: grid;
  flex: 0 0 auto;
  width: 42px;
  height: 42px;
  align-items: center;
  justify-content: center;
  place-items: center;
  border-radius: 11px;
  line-height: 0;
}

.metric-card__icon :deep(.app-icon) {
  display: block;
  width: 20px;
  height: 20px;
  margin: 0;
}

.metric-card__icon--blue {
  background: #e0f2fe;
  color: #0284c7;
}

.metric-card__icon--green {
  background: #eaf8ef;
  color: #36a965;
}

.metric-card__icon--purple {
  background: #f1edff;
  color: #7b61d1;
}

.metric-card__icon--orange {
  background: #fff4e5;
  color: #e69a2e;
}

.metric-card > div {
  min-width: 0;
}

.metric-card > div > span {
  display: block;
  color: #667286;
  font-size: 12px;
}

.metric-card strong {
  display: block;
  overflow: hidden;
  margin: 5px 0 3px;
  font-size: 22px;
  line-height: 1.2;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.metric-card small {
  display: block;
  overflow: hidden;
  font-size: 11px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.workspace-grid {
  display: grid;
  grid-template-columns: minmax(0, 0.95fr) minmax(0, 1.05fr);
  gap: 16px;
}

.panel {
  min-width: 0;
  overflow: hidden;
  border: 1px solid var(--scheduler-line);
  border-radius: 11px;
  background: var(--scheduler-surface);
  box-shadow: 0 2px 9px rgba(30, 52, 77, 0.035);
}

.panel__header {
  justify-content: space-between;
  gap: 12px;
  border-bottom: 1px solid #edf0f4;
  padding: 15px 18px;
}

.panel__header h3 {
  font-size: 14px;
  font-weight: 700;
}

.panel__header p {
  margin-top: 2px;
  font-size: 11px;
}

.schedule-form {
  padding-bottom: 16px;
}

.form-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 13px;
  padding: 16px 18px 0;
}

.field > span,
.weekday-field > span {
  display: block;
  margin-bottom: 6px;
  color: #576274;
  font-size: 12px;
  font-weight: 600;
}

.field input,
.field select {
  width: 100%;
  height: 38px;
  box-sizing: border-box;
  border: 1px solid #d8dee8;
  border-radius: 8px;
  background: #fff;
  padding: 0 10px;
  color: var(--scheduler-text);
  outline: none;
}

.field input:focus,
.field select:focus {
  border-color: var(--scheduler-blue);
  box-shadow: 0 0 0 3px rgba(50, 135, 245, 0.1);
}

.scheduler-select,
.scheduler-input,
.scheduler-time-picker,
.scheduler-number {
  width: 100%;
}

.inline-fields .scheduler-select,
.inline-fields .scheduler-time-picker,
.inline-fields .scheduler-number {
  height: 40px;
  align-self: start;
}

:global(.scheduler-dialog .scheduler-time-picker.el-date-editor) {
  --el-input-height: 40px;
  width: 100%;
  height: 40px !important;
}

.scheduler-select :deep(.el-select__wrapper),
.scheduler-input :deep(.el-input__wrapper),
.scheduler-time-picker :deep(.el-input__wrapper),
.scheduler-number :deep(.el-input__wrapper) {
  height: 40px;
  box-sizing: border-box;
  min-height: 40px;
  border-radius: 9px;
  background: #fff;
  box-shadow: 0 0 0 1px #d8dee8 inset;
  transition: box-shadow 0.16s ease;
}

:global(.scheduler-dialog .inline-fields .scheduler-select .el-select__wrapper),
:global(.scheduler-dialog .inline-fields .scheduler-time-picker .el-input__wrapper) {
  height: 40px !important;
  min-height: 40px !important;
  max-height: 40px;
  box-sizing: border-box;
  align-items: center;
  padding-block: 0;
}

:global(.scheduler-dialog .inline-fields .scheduler-select .el-select__selection),
:global(.scheduler-dialog .inline-fields .scheduler-time-picker .el-input__prefix),
:global(.scheduler-dialog .inline-fields .scheduler-time-picker .el-input__prefix-inner),
:global(.scheduler-dialog .inline-fields .scheduler-time-picker .el-input__suffix),
:global(.scheduler-dialog .inline-fields .scheduler-time-picker .el-input__suffix-inner) {
  height: 100%;
  align-items: center;
}

.scheduler-select :deep(.el-select__wrapper:hover),
.scheduler-input :deep(.el-input__wrapper:hover),
.scheduler-time-picker :deep(.el-input__wrapper:hover),
.scheduler-number :deep(.el-input__wrapper:hover) {
  box-shadow: 0 0 0 1px #b7c4d3 inset;
}

.scheduler-select :deep(.el-select__wrapper.is-focused),
.scheduler-input :deep(.el-input__wrapper.is-focus),
.scheduler-time-picker :deep(.el-input__wrapper.is-focus),
.scheduler-number :deep(.el-input__wrapper.is-focus) {
  box-shadow:
    0 0 0 1px var(--scheduler-blue) inset,
    0 0 0 3px rgba(14, 165, 233, 0.11);
}

.scheduler-select :deep(.el-select__selected-item),
.scheduler-input :deep(.el-input__inner),
.scheduler-time-picker :deep(.el-input__inner),
.scheduler-number :deep(.el-input__inner) {
  color: #344256;
  font-size: 12px;
}

:global(.ticket-scheduler-select-popper.el-popper) {
  overflow: hidden;
  border: 1px solid #dde6ef;
  border-radius: 10px;
  box-shadow: 0 12px 30px rgba(15, 23, 42, 0.14);
}

:global(.ticket-scheduler-select-popper .el-select-dropdown__item) {
  height: 36px;
  border-radius: 7px;
  margin: 2px 6px;
  padding: 0 10px;
  color: #526174;
  font-size: 12px;
  line-height: 36px;
}

:global(.ticket-scheduler-select-popper .el-select-dropdown__item.is-hovering) {
  background: #eef8fd;
  color: #0369a1;
}

:global(.ticket-scheduler-select-popper .el-select-dropdown__item.is-selected) {
  background: #e0f2fe;
  color: #0284c7;
  font-weight: 700;
}

:global(.ticket-scheduler-time-popper.el-popper) {
  overflow: hidden;
  border: 1px solid #dde6ef;
  border-radius: 10px;
  box-shadow: 0 12px 30px rgba(15, 23, 42, 0.14);
}

:global(.ticket-scheduler-time-popper .el-time-spinner__item.is-active:not(.is-disabled)) {
  color: #0284c7;
  font-weight: 700;
}

.scheduler-switch {
  --el-switch-on-color: #0ea5e9;
  --el-switch-off-color: #cbd5e1;
  flex: 0 0 auto;
}

.scheduler-switch :deep(.el-switch__core) {
  min-width: 42px;
  height: 22px;
}

.scheduler-switch :deep(.el-switch__inner) {
  font-size: 10px;
  font-weight: 700;
}

.weekday-field {
  padding: 0;
}

.weekday-options {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.weekday-options :deep(.el-checkbox-button) {
  margin: 0;
}

.weekday-options :deep(.el-checkbox-button__inner) {
  min-width: 43px;
  border: 1px solid #dbe2eb !important;
  border-radius: 8px !important;
  padding: 7px 9px;
  color: #687487;
  font-size: 10px;
  box-shadow: none !important;
}

.weekday-options :deep(.el-checkbox-button.is-checked .el-checkbox-button__inner) {
  border-color: #7dd3fc !important;
  background: #e0f2fe;
  color: #0284c7;
}

.weekday-options :deep(.el-checkbox-button__original:focus-visible + .el-checkbox-button__inner) {
  box-shadow: 0 0 0 3px rgba(14, 165, 233, 0.16) !important;
}

.advanced-fields {
  margin: 14px 18px 0;
  border-top: 1px solid #edf0f4;
  padding-top: 11px;
}

.advanced-fields summary {
  color: #5d697c;
  cursor: pointer;
  font-size: 12px;
  font-weight: 600;
}

.advanced-fields .form-grid {
  padding: 12px 0 0;
}

.form-actions {
  gap: 8px;
  padding: 16px 18px 0;
}

.button {
  display: inline-flex;
  height: 36px;
  gap: 7px;
  align-items: center;
  justify-content: center;
  border: 1px solid transparent;
  border-radius: 8px;
  padding: 0 13px;
  cursor: pointer;
  font-size: 12px;
  font-weight: 600;
}

.button:disabled {
  cursor: not-allowed;
  opacity: 0.55;
}

.button--primary {
  background: linear-gradient(135deg, var(--scheduler-blue), var(--ag, #0284c7));
  color: #fff;
  box-shadow: 0 4px 12px rgba(14, 165, 233, 0.2);
}

.button--secondary {
  border-color: #dce2ea;
  background: #fff;
  color: #556174;
}

.plan-panel {
  min-height: 390px;
}

.plan-list {
  display: grid;
  max-height: 430px;
  gap: 10px;
  overflow: auto;
  padding: 14px;
}

.plan-item {
  width: 100%;
  min-width: 0;
  box-sizing: border-box;
  border: 1px solid #e6ebf2;
  border-radius: 10px;
  background: #fff;
  padding: 13px;
}

.plan-item__heading {
  gap: 9px;
}

.plan-item__heading > div {
  min-width: 0;
}

.plan-item strong {
  display: block;
  overflow: hidden;
  font-size: 13px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.plan-item small {
  display: block;
  margin-top: 2px;
  font-size: 11px;
}

.status-dot {
  width: 8px;
  height: 8px;
  flex: 0 0 auto;
  border-radius: 50%;
  background: #b6c0ce;
}

.status-dot--active {
  background: #48b875;
  box-shadow: 0 0 0 4px #eaf8ef;
}

.state-tag {
  margin-left: auto;
  border-radius: 999px;
  background: #eaf8ef;
  padding: 4px 8px;
  color: #2f9055;
  font-size: 10px;
  white-space: nowrap;
}

.state-tag--paused {
  background: #f0f2f5;
  color: #768194;
}

.plan-item dl {
  display: grid;
  grid-template-columns: 1.15fr 0.85fr;
  gap: 8px;
  margin: 12px 0;
  border-radius: 8px;
  background: var(--scheduler-soft);
  padding: 9px 10px;
}

.plan-item dl div {
  min-width: 0;
}

.plan-item dl .plan-item__email {
  grid-column: 1 / -1;
}

.plan-item dt {
  color: #8a95a5;
  font-size: 10px;
}

.plan-item dd {
  overflow: hidden;
  margin: 3px 0 0;
  font-size: 11px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.plan-item footer {
  justify-content: flex-end;
  gap: 12px;
}

.plan-item footer button,
.file-actions button {
  border: 0;
  background: transparent;
  color: #347edb;
  cursor: pointer;
  font-size: 11px;
}

.plan-item footer .run-now {
  display: inline-flex;
  height: 28px;
  gap: 5px;
  align-items: center;
  border: 1px solid #7dd3fc;
  border-radius: 7px;
  background: #f0f9ff;
  padding: 0 9px;
  color: #0369a1;
  font-weight: 700;
}

.plan-item footer .run-now:hover:not(:disabled) {
  border-color: #38bdf8;
  background: #e0f2fe;
}

.plan-item footer .run-now:disabled {
  cursor: wait;
  opacity: 0.68;
}

.plan-item footer .danger {
  color: #d54f54;
}

.empty-state {
  display: grid;
  min-height: 245px;
  place-content: center;
  justify-items: center;
  gap: 10px;
  color: #9aa5b4;
  font-size: 12px;
  padding: 24px;
  text-align: center;
}

.empty-state :deep(svg) {
  width: 36px;
  height: 36px;
  color: #cbd5e1;
  margin-bottom: 4px;
}

.empty-state strong {
  font-size: 14px;
  font-weight: 700;
}

.empty-state span {
  font-size: 11px;
  max-width: 220px;
  line-height: 1.55;
}

.empty-state--wide {
  min-height: 140px;
}

.result-panel {
  display: flex;
  height: 100%;
  min-height: 0;
  flex-direction: column;
}

.result-panel > .empty-state--history,
.result-panel > .history-list {
  flex: 1 1 auto;
}

.result-table-wrap {
  overflow: auto;
}

.result-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12px;
}

.result-table th {
  background: #f7f9fc;
  color: #657184;
  font-weight: 600;
  text-align: left;
  white-space: nowrap;
}

.result-table th,
.result-table td {
  border-bottom: 1px solid #edf0f4;
  padding: 11px 14px;
  vertical-align: middle;
}

.result-table td:nth-child(2) {
  min-width: 240px;
}

.result-table small {
  display: block;
  max-width: 520px;
  overflow: hidden;
  margin-top: 3px;
  font-size: 10px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.status-badge {
  display: inline-flex;
  border-radius: 999px;
  padding: 4px 8px;
  font-size: 10px;
  font-weight: 600;
  white-space: nowrap;
}

.status-badge--success {
  background: #eaf8ef;
  color: #2f9055;
}

.status-badge--partial {
  background: #fff4e5;
  color: #a76a12;
}

.status-badge--failed {
  background: #fff0f0;
  color: #c7444b;
}

.status-badge--running {
  background: #eaf3ff;
  color: #2774d5;
}

.status-badge--queued,
.status-badge--claimed {
  background: #f0f2f5;
  color: #687487;
}

.status-badge--finalizing {
  background: #eefbf6;
  color: #20865b;
}

.file-actions {
  gap: 8px;
}

.file-actions button {
  display: inline-flex;
  gap: 5px;
  align-items: center;
  border: 1px solid transparent;
  border-radius: 8px;
  background: #edf5ff;
  padding: 6px 12px;
  color: #2563eb;
  font-weight: 600;
  transition: all 0.16s ease;
}

.file-actions button:hover {
  background: #dbeafe;
  border-color: #93c5fd;
  transform: translateY(-1px);
}

.file-actions button :deep(.app-icon) {
  width: 13px;
  height: 13px;
}

.spin {
  animation: scheduler-spin 0.85s linear infinite;
}

.scheduler-modal-enter-active,
.scheduler-modal-leave-active {
  transition: opacity 0.18s ease;
}

.scheduler-modal-enter-active .scheduler-dialog,
.scheduler-modal-leave-active .scheduler-dialog {
  transition: transform 0.22s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.18s ease;
}

.scheduler-modal-enter-from,
.scheduler-modal-leave-to {
  opacity: 0;
}

.scheduler-modal-enter-from .scheduler-dialog,
.scheduler-modal-leave-to .scheduler-dialog {
  opacity: 0;
  transform: translateY(12px) scale(0.985);
}

@keyframes scheduler-spin {
  to { transform: rotate(360deg); }
}

@media (max-width: 1120px) {
  .metric-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .workspace-grid {
    grid-template-columns: 1fr;
  }
}

@media (max-width: 820px) {
  .scheduler-dialog__body {
    overflow: auto;
  }

  .scheduler-page,
  .scheduler-view,
  .schedule-builder {
    height: auto;
    min-height: auto;
    overflow: visible;
  }

  .scheduler-page {
    grid-template-rows: auto;
  }

  .scheduler-view {
    display: grid;
  }

  .schedule-builder {
    grid-template-rows: auto;
  }

  .schedule-builder__grid,
  .history-layout {
    grid-template-columns: 1fr;
    min-height: auto;
    overflow: visible;
  }

  .schedule-builder__left {
    grid-template-rows: auto;
    align-content: start;
    min-height: auto;
    overflow: visible;
  }

  .schedule-builder__left .builder-card {
    height: auto;
  }

  .schedule-builder__left .builder-card__body,
  .history-side {
    overflow: visible;
  }

  .schedule-builder__right {
    grid-template-columns: 1fr;
    grid-template-rows: auto;
    overflow: visible;
    contain: none;
  }

  .schedule-builder__right .plan-panel {
    min-height: 390px;
    overflow: visible;
  }

  .setup-steps {
    overflow-x: auto;
    grid-template-columns: repeat(4, minmax(135px, 1fr));
    padding: 3px 2px 7px;
  }

  .scheduler-footer {
    align-items: flex-start;
    flex-direction: column;
  }

  .scheduler-footer > div {
    width: 100%;
    justify-content: flex-end;
  }
}

@media (max-width: 680px) {
  .scheduler-backdrop {
    padding: 10px;
  }

  .scheduler-dialog {
    width: calc(100vw - 20px);
    height: calc(100vh - 20px);
    max-height: calc(100vh - 20px);
  }

  .scheduler-dialog__body {
    padding: 12px;
  }

  .scheduler-dialog__body--schedule {
    padding-bottom: 0;
  }

  .scheduler-footer {
    margin-inline: -12px;
  }

  .metric-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 9px;
  }

  .form-grid {
    grid-template-columns: 1fr;
  }

  .inline-fields {
    grid-template-columns: 1fr;
  }

  .page-heading {
    align-items: flex-start;
    flex-direction: column;
  }

  .page-heading__actions {
    width: 100%;
    flex-wrap: wrap;
    justify-content: flex-end;
  }

  .server-chip {
    display: none;
  }

  .metric-card {
    min-height: auto;
    padding: 12px;
  }

  .plan-list {
    max-height: none;
    overflow: visible;
  }

  .history-list {
    max-height: none;
    overflow: visible;
  }

  .history-item__main {
    align-items: flex-start;
    flex-direction: column;
  }

  .history-item__numbers {
    width: 100%;
  }

  .history-item__numbers span {
    flex: 1;
  }

  .scheduler-footer > span {
    display: none;
  }
}

@media (max-width: 420px) {
  .metric-grid {
    grid-template-columns: 1fr;
  }

  .scheduler-tabs {
    width: 100%;
  }

  .scheduler-tabs button {
    flex: 1;
    justify-content: center;
  }
}
</style>
