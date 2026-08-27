<template>
  <div class="scheduler-entry">
    <button class="scheduler-trigger" type="button" @click="openScheduleDialog('schedule', $event)">
      <AppIcon name="calendar" />
      定时任务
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

                <!-- 方案 A：Master-Detail 布局 -->
                <template v-if="activeView === 'schedule'">
                  <div class="schedule-builder">
                    <div class="schedule-builder__grid">
                      <!-- 左侧 Master: 任务导航与管理 -->
                      <div class="schedule-builder__left">
                        <TicketOwnerScheduleMasterList
                          :schedules="schedules"
                          :selected-schedule-id="editingScheduleId"
                          :loading="loading"
                          :triggering-schedule-id="triggeringScheduleId"
                          :is-schedule-running="isScheduleRunning"
                          :accounts="accounts"
                          :selected-account-key="props.selectedAccountKey"
                          :selected-account-username="props.selectedAccountUsername"
                          @create-new="resetForm"
                          @select-schedule="editSchedule"
                          @trigger-schedule-now="triggerScheduleNow"
                          @toggle-schedule="toggleSchedule"
                          @delete-schedule="deleteSchedule"
                          @view-history="activeView = 'history'"
                        />
                      </div>

                      <!-- 右侧 Detail: 任务配置工作台 -->
                      <div class="schedule-builder__right">
                        <TicketOwnerScheduleDetailForm
                          :form="form"
                          :editing-schedule-id="editingScheduleId"
                          :selected-account-fallback="selectedAccountFallback"
                          :accounts="accounts"
                          :saved-auxiliary-files="editingScheduleAuxiliaryFiles"
                          :release-files="pendingReleaseFiles"
                          :factory-price-files="pendingFactoryPriceFiles"
                          :can-save="canSave"
                          :saving="saving"
                          @update:form="Object.assign(form, $event)"
                          @update:release-files="pendingReleaseFiles = $event"
                          @update:factory-price-files="pendingFactoryPriceFiles = $event"
                          @clear-saved="clearSavedAuxiliaryFiles"
                          @save-schedule="saveSchedule"
                          @reset-form="resetForm"
                          @close="closeScheduleDialog"
                        />
                      </div>
                    </div>
                  </div>
                </template>

                <!-- 历史记录视图 -->
                <template v-else>
                  <TicketOwnerScheduleHistoryView
                    :metrics="metrics"
                    :jobs="jobs"
                    :loading="loading"
                    :latest-job="latestJob"
                    :successful-job-count="successfulJobCount"
                    :partial-job-count="partialJobCount"
                    :failed-job-count="failedJobCount"
                    @download-file="downloadFile"
                  />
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
import { ElMessageBox } from 'element-plus'
import AppIcon from '../../../shared/ui/AppIcon.vue'
import TicketOwnerScheduleMasterList, {
  type Account,
  type Schedule,
} from './ticket-owner-scheduler/TicketOwnerScheduleMasterList.vue'
import TicketOwnerScheduleDetailForm, {
  type ScheduleForm,
} from './ticket-owner-scheduler/TicketOwnerScheduleDetailForm.vue'
import TicketOwnerScheduleHistoryView, {
  type Metric,
  type ResultFile,
  type ScheduleJob,
} from './ticket-owner-scheduler/TicketOwnerScheduleHistoryView.vue'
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

const editingScheduleAuxiliaryFiles = computed(() => {
  const schedule = schedules.value.find((item) => item.scheduleId === editingScheduleId.value)
  return schedule?.auxiliaryFiles || emptyScheduleAuxiliaryFiles()
})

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
    anchor.download = file.fileName || file.fileRole
    document.body.append(anchor)
    anchor.click()
    anchor.remove()
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1500)
  } catch (error) {
    setNotice(readErrorMessage(error, '下载结果文件失败。'), 'warning')
  }
}

function friendlyAccountLabel(accountKey: string, username?: string): string {
  const normalizedUsername = String(username || '').trim()
  if (normalizedUsername) return normalizedUsername
  const normalizedAccountKey = String(accountKey || '').trim()
  if (!normalizedAccountKey) return '—'
  return normalizedAccountKey === 'default' ? '默认账号' : normalizedAccountKey
}

function statusKey(status: string): string {
  const normalized = String(status || '').toLowerCase()
  return ['queued', 'claimed', 'running', 'finalizing', 'success', 'partial', 'failed', 'interrupted'].includes(normalized)
    ? normalized
    : 'claimed'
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
.button:focus-visible {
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
  width: min(1380px, calc(100vw - 48px));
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
  padding: 12px 16px;
  scrollbar-color: #cbd5e1 transparent;
  scrollbar-width: thin;
}

.scheduler-dialog__body--schedule {
  padding-bottom: 0;
}

.scheduler-page {
  display: grid;
  height: 100%;
  gap: 10px;
  grid-template-rows: auto minmax(0, 1fr);
  min-width: 0;
  min-height: 0;
  color: var(--scheduler-text);
}

.scheduler-tabs {
  display: flex;
  align-items: center;
  gap: 6px;
  border-bottom: 1px solid #e2e8f0;
  padding-bottom: 6px;
}

.scheduler-tabs button {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 6px 14px;
  border: 1px solid transparent;
  border-radius: 6px;
  background: transparent;
  color: #64748b;
  font-size: 12px;
  font-weight: 700;
  cursor: pointer;
  transition: all 0.18s ease;
}

.scheduler-tabs button:hover {
  color: #0f172a;
  background: #f1f5f9;
}

.scheduler-tabs button.active {
  color: #0284c7;
  background: #e0f2fe;
  border-color: #bae6fd;
}

.scheduler-view {
  display: flex;
  min-height: 0;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
  overflow: hidden;
}

.schedule-builder {
  display: grid;
  min-height: 0;
  flex: 1 1 auto;
  gap: 10px;
  grid-template-rows: minmax(0, 1fr);
  overflow: hidden;
}

.schedule-builder__grid {
  display: grid;
  min-height: 0;
  grid-template-columns: minmax(320px, 0.85fr) minmax(460px, 1.35fr);
  gap: 10px;
  align-items: stretch;
  overflow: hidden;
}

.schedule-builder__left {
  display: grid;
  min-width: 0;
  min-height: 0;
  gap: 10px;
  align-content: stretch;
  grid-template-rows: minmax(0, 1fr);
  overflow: hidden;
}

.schedule-builder__right {
  display: grid;
  min-width: 0;
  min-height: 0;
  gap: 10px;
  align-content: stretch;
  grid-template-rows: minmax(0, 1fr);
  overflow: hidden;
  contain: size;
}

.page-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 16px;
  border-bottom: 1px solid #e2e8f0;
  background: #ffffff;
}

.page-heading__main {
  display: flex;
  align-items: center;
  gap: 12px;
}

.page-heading__icon {
  display: grid;
  width: 36px;
  height: 36px;
  place-items: center;
  border-radius: 10px;
  background: #e0f2fe;
  color: #0284c7;
}

.page-heading__main h2 {
  margin: 0;
  color: #0f172a;
  font-size: 16px;
  font-weight: 800;
}

.page-heading__main p {
  margin: 2px 0 0;
  color: #64748b;
  font-size: 11px;
}

.page-heading__actions {
  display: flex;
  align-items: center;
  gap: 10px;
}

.server-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 10px;
  border-radius: 999px;
  background: #f0fdf4;
  border: 1px solid #bbf7d0;
  color: #166534;
  font-size: 11px;
  font-weight: 700;
}

.dialog-close {
  display: grid;
  width: 32px;
  height: 32px;
  place-items: center;
  border: 1px solid #e2e8f0;
  border-radius: 8px;
  background: #ffffff;
  color: #64748b;
  cursor: pointer;
  transition: all 0.15s ease;
}

.dialog-close:hover {
  background: #fee2e2;
  border-color: #fecaca;
  color: #ef4444;
}

.notice {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 14px;
  border-radius: 8px;
  font-size: 12px;
  font-weight: 600;
  animation: fadeIn 0.2s ease;
}

.notice--success {
  background: #f0fdf4;
  border: 1px solid #bbf7d0;
  color: #166534;
}

.notice--warning {
  background: #fffbeb;
  border: 1px solid #fef3c7;
  color: #92400e;
}

.button {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 32px;
  padding: 0 12px;
  border-radius: 6px;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  transition: all 0.15s ease;
}

.button--secondary {
  border: 1px solid #cbd5e1;
  background: #ffffff;
  color: #475569;
}

.button--secondary:hover {
  background: #f8fafc;
  border-color: #94a3b8;
}

.spin {
  animation: spin 1s linear infinite;
}

@keyframes spin {
  from { transform: rotate(0deg); }
  to { transform: rotate(360deg); }
}

@keyframes fadeIn {
  from { opacity: 0; transform: translateY(-4px); }
  to { opacity: 1; transform: translateY(0); }
}

@media (max-width: 820px) {
  .scheduler-dialog__body {
    overflow: auto;
  }
  .schedule-builder__grid {
    grid-template-columns: 1fr;
    height: auto;
    overflow: visible;
  }
  .schedule-builder__left,
  .schedule-builder__right {
    height: auto;
    overflow: visible;
    contain: none;
  }
}
</style>
