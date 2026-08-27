<template>
  <div class="local-schedule-entry">
    <button
      class="local-schedule-entry__button"
      type="button"
      title="设置和管理本机定时任务"
      @click="openDialog"
    >
      <AppIcon name="calendar" />
      <span>定时任务</span>
      <small v-if="schedules.length">{{ schedules.length }}</small>
    </button>

    <el-dialog
      v-model="dialogOpen"
      class="local-schedule-dialog"
      width="min(940px, calc(100vw - 48px))"
      :close-on-click-modal="false"
      append-to-body
      destroy-on-close
    >
      <template #header>
        <div class="local-schedule-dialog__heading">
          <span class="local-schedule-dialog__icon"><AppIcon name="calendar" /></span>
          <div>
            <h3>本机定时任务</h3>
            <p>到点自动运行当前自动化流程</p>
          </div>
        </div>
      </template>

      <div class="local-schedule-dialog__body">
        <!-- 左侧：新建计划表单 -->
        <section class="local-schedule-form" aria-labelledby="local-schedule-form-title">
          <div class="local-schedule-form__item">
            <label id="local-schedule-form-title" class="local-schedule-form__label">任务名称</label>
            <el-input
              v-model.trim="form.scheduleName"
              maxlength="120"
              placeholder="输入任务名称"
              clearable
            />
          </div>

          <div class="local-schedule-form__row">
            <div class="local-schedule-form__item">
              <label class="local-schedule-form__label">重复方式</label>
              <el-select v-model="form.cadence" style="width: 100%;">
                <el-option label="每天" value="daily" />
                <el-option label="每周" value="weekly" />
              </el-select>
            </div>
            <div class="local-schedule-form__item">
              <label class="local-schedule-form__label">执行时间</label>
              <el-time-picker
                v-model="form.runTime"
                format="HH:mm"
                value-format="HH:mm"
                :clearable="false"
                placeholder="选择时间"
                style="width: 100%;"
              />
            </div>
          </div>

          <!-- 星期选择器 -->
          <div v-if="form.cadence === 'weekly'" class="local-schedule-form__item">
            <label class="local-schedule-form__label">执行星期</label>
            <div class="local-schedule-form__weekdays">
              <button
                v-for="weekday in weekdayOptions"
                :key="weekday.value"
                type="button"
                :class="{ active: form.weekdays.includes(weekday.value) }"
                @click="toggleWeekday(weekday.value)"
              >
                {{ weekday.label }}
              </button>
            </div>
          </div>

          <!-- 任务 Excel 选择卡片 -->
          <div
            v-if="showsFileInput"
            class="local-schedule-file"
            :class="{ 'is-dragging': fileDragging, 'has-file': Boolean(scheduleFile) }"
            @dragenter.prevent="fileDragging = true"
            @dragover.prevent="fileDragging = true"
            @dragleave.prevent="fileDragging = false"
            @drop.prevent="handleFileDrop"
          >
            <div class="local-schedule-file__main">
              <span class="local-schedule-file__icon">
                <AppIcon name="table" />
              </span>
              <div class="local-schedule-file__info">
                <span class="local-schedule-file__tag">
                  任务 Excel{{ fileRequirement === 'optional' ? '（可选）' : '' }}
                </span>
                <strong :title="scheduleFile?.name || ''">
                  {{ scheduleFile?.name || '点击或拖拽上传 Excel 文件' }}
                </strong>
                <small v-if="scheduleFile">
                  {{ formatSize(scheduleFile.size) }}
                </small>
                <small v-else>
                  支持 .xlsx、.xls、.xlsm
                </small>
              </div>
            </div>
            <el-button
              class="local-schedule-file__btn"
              type="primary"
              plain
              @click="openFilePicker"
            >
              <AppIcon :name="scheduleFile ? 'refresh-cw' : 'upload-cloud'" />
              <span>{{ scheduleFile ? '更换文件' : '选择文件' }}</span>
            </el-button>
            <input
              ref="fileInputRef"
              class="local-schedule-file__input"
              type="file"
              accept=".xlsx,.xls,.xlsm"
              @change="handleFileInput"
            />
          </div>

          <div v-if="booleanConfigurationFields.length" class="local-schedule-options">
            <label class="local-schedule-form__label">执行选项</label>
            <div
              v-for="field in booleanConfigurationFields"
              :key="field.key"
              class="local-schedule-options__item"
            >
              <div class="local-schedule-options__copy">
                <strong>{{ field.label }}</strong>
                <small v-if="field.description">{{ field.description }}</small>
              </div>
              <div class="local-schedule-options__control">
                <span>{{ booleanConfigurationValues[field.key]
                  ? (field.activeText || '开启')
                  : (field.inactiveText || '关闭') }}</span>
                <el-switch v-model="booleanConfigurationValues[field.key]" />
              </div>
            </div>
          </div>

          <!-- 调度说明精炼 -->
          <div class="local-schedule-form__notice">
            <span class="local-schedule-form__notice-icon"><AppIcon name="monitor-code" /></span>
            <p>电脑保持开机并运行 TOS，任务到期后将自动在后台调度执行。</p>
          </div>

          <button
            class="local-schedule-form__save"
            type="button"
            :disabled="saving || (requiresScheduleFile && !scheduleFile)"
            @click="saveSchedule"
          >
            <AppIcon :name="saving ? 'loader' : 'plus'" :class="{ spin: saving }" />
            <span>{{ saving ? '正在保存...' : '创建定时任务' }}</span>
          </button>
        </section>

        <!-- 右侧：已保存计划列表 -->
        <section class="local-schedule-list" aria-labelledby="local-schedule-list-title">
          <header>
            <div class="local-schedule-list__head-title">
              <span id="local-schedule-list-title">已保存计划</span>
              <span class="local-schedule-list__badge">{{ schedules.length }}</span>
            </div>
            <button
              type="button"
              :disabled="loading"
              title="刷新计划列表"
              class="local-schedule-list__refresh"
              @click="refreshSchedules"
            >
              <AppIcon name="refresh-cw" :class="{ spin: loading }" />
            </button>
          </header>

          <div v-if="!schedules.length && !loading" class="local-schedule-list__empty">
            <span class="local-schedule-list__empty-icon"><AppIcon name="calendar" /></span>
            <strong>暂无定时任务</strong>
            <p>{{ emptyScheduleHint }}</p>
          </div>

          <div v-else class="local-schedule-list__items">
            <article v-for="schedule in schedules" :key="schedule.scheduleId">
              <div class="local-schedule-list__main">
                <div class="local-schedule-list__meta-row">
                  <span class="local-schedule-list__state" :class="scheduleStateClass(schedule)">
                    {{ scheduleStateLabel(schedule) }}
                  </span>
                  <span class="local-schedule-list__cadence-text">{{ describeLocalAutomationSchedule(schedule) }}</span>
                </div>
                <strong class="local-schedule-list__name">{{ schedule.scheduleName }}</strong>
                <div class="local-schedule-list__source-chip" :title="schedule.sourceFileName || '无需 Excel'">
                  <AppIcon :name="schedule.sourceFileName ? 'table' : 'file-check'" />
                  <span>{{ schedule.sourceFileName || '无需 Excel' }}</span>
                </div>
                <p class="local-schedule-list__next-run">
                  <AppIcon name="clock" />
                  <span>下次执行：{{ formatDate(schedule.nextRunAt) }}</span>
                </p>
                <em v-if="schedule.lastMessage" class="local-schedule-list__msg">{{ schedule.lastMessage }}</em>
              </div>
              <div class="local-schedule-list__actions">
                <button type="button" class="btn-run" :disabled="schedule.lastStatus === 'running'" @click="runNow(schedule)">
                  立即运行
                </button>
                <button type="button" class="btn-toggle" :disabled="schedule.lastStatus === 'running'" @click="toggleSchedule(schedule)">
                  {{ schedule.enabled ? '暂停' : '启用' }}
                </button>
                <button class="btn-delete danger" type="button" :disabled="schedule.lastStatus === 'running'" @click="removeSchedule(schedule)">
                  删除
                </button>
              </div>
            </article>
          </div>
        </section>
      </div>
    </el-dialog>
  </div>
</template>

<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import {
  ElButton,
  ElDialog,
  ElInput,
  ElMessage,
  ElMessageBox,
  ElOption,
  ElSelect,
  ElSwitch,
  ElTimePicker,
} from 'element-plus'
import AppIcon from '../../../shared/ui/AppIcon.vue'
import {
  deleteLocalAutomationSchedule,
  buildLocalAutomationScheduleRequestPayload,
  describeLocalAutomationSchedule,
  listLocalAutomationSchedules,
  requestLocalAutomationScheduleRunNow,
  saveLocalAutomationSchedule,
  setLocalAutomationScheduleEnabled,
  type LocalAutomationSchedule,
  type LocalAutomationScheduleCadence,
  type LocalAutomationScheduleBooleanConfigurationField,
  type LocalAutomationScheduleFileRequirement,
} from '../localAutomationSchedule'
import type { AutomationScheduledRunRegistration } from '../webAutomationApi'

const props = withDefaults(defineProps<{
  automationId: string
  automationTitle: string
  routePath: string
  file?: File | null
  fileRequirement?: LocalAutomationScheduleFileRequirement
  accountKey?: string
  configuration?: Record<string, unknown>
  booleanConfigurationFields?: LocalAutomationScheduleBooleanConfigurationField[]
  executorAppId?: string
  executorPath?: string
  executorToken?: string
  validateConfiguration?: () => void | Promise<void>
  resolveCredentials?: () => Promise<Record<string, string>>
  prepareScheduledExecution?: (input: {
    scheduleId: string
    scheduleName: string
    sourceFile: File
  }) => Promise<AutomationScheduledRunRegistration>
}>(), {
  accountKey: 'default',
  file: null,
  fileRequirement: 'required',
  configuration: () => ({}),
  booleanConfigurationFields: () => [],
  executorAppId: '',
  executorPath: '',
  executorToken: '',
  validateConfiguration: undefined,
  resolveCredentials: undefined,
  prepareScheduledExecution: undefined,
})

const dialogOpen = ref(false)
const loading = ref(false)
const saving = ref(false)
const scheduleFile = ref<File | null>(null)
const fileInputRef = ref<HTMLInputElement | null>(null)
const fileDragging = ref(false)
const schedules = ref<LocalAutomationSchedule[]>([])
const booleanConfigurationValues = reactive<Record<string, boolean>>({})
const form = reactive({
  scheduleName: '',
  cadence: 'daily' as LocalAutomationScheduleCadence,
  runTime: defaultRunTime(),
  weekdays: [1, 2, 3, 4, 5],
})
const weekdayOptions = [
  { value: 1, label: '一' },
  { value: 2, label: '二' },
  { value: 3, label: '三' },
  { value: 4, label: '四' },
  { value: 5, label: '五' },
  { value: 6, label: '六' },
  { value: 0, label: '日' },
]

const defaultScheduleName = computed(() => (
  scheduleFile.value ? `${scheduleFile.value.name} 定时任务` : `${props.automationTitle} 定时任务`
))
const showsFileInput = computed(() => props.fileRequirement !== 'none')
const requiresScheduleFile = computed(() => props.fileRequirement === 'required')
const emptyScheduleHint = computed(() => {
  if (props.fileRequirement === 'required') return '在左侧配置时间并绑定 Excel 即可创建'
  if (props.fileRequirement === 'optional') return '在左侧配置时间，可按需绑定 Excel 后创建'
  return '在左侧配置执行时间即可创建'
})

watch(() => scheduleFile.value?.name, () => {
  form.scheduleName = defaultScheduleName.value
}, { immediate: true })

async function openDialog(): Promise<void> {
  scheduleFile.value = props.fileRequirement === 'none' ? null : props.file || null
  for (const field of props.booleanConfigurationFields) {
    booleanConfigurationValues[field.key] = Boolean(props.configuration[field.key])
  }
  fileDragging.value = false
  if (fileInputRef.value) fileInputRef.value.value = ''
  dialogOpen.value = true
  await refreshSchedules()
}

async function refreshSchedules(): Promise<void> {
  loading.value = true
  try {
    schedules.value = await listLocalAutomationSchedules(props.automationId)
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : String(error))
  } finally {
    loading.value = false
  }
}

async function saveSchedule(): Promise<void> {
  const sourceFile = scheduleFile.value
  if (saving.value || (requiresScheduleFile.value && !sourceFile)) return
  if (!form.scheduleName) {
    ElMessage.warning('请填写任务名称。')
    return
  }
  if (form.cadence === 'weekly' && !form.weekdays.length) {
    ElMessage.warning('请至少选择一个执行星期。')
    return
  }
  if (!props.executorAppId || !props.executorPath) {
    ElMessage.error('当前自动化没有配置本机执行器，无法创建定时任务。')
    return
  }
  if (!props.resolveCredentials) {
    ElMessage.error('当前自动化没有提供账号解析能力，无法创建定时任务。')
    return
  }
  saving.value = true
  try {
    await props.validateConfiguration?.()
    const resolvedCredentials = await props.resolveCredentials()
    const scheduleId = createScheduleId()
    const scheduledRun = props.prepareScheduledExecution && sourceFile
      ? await props.prepareScheduledExecution({
          scheduleId,
          scheduleName: form.scheduleName,
          sourceFile,
        })
      : null
    await saveLocalAutomationSchedule({
      scheduleId,
      automationId: props.automationId,
      automationTitle: props.automationTitle,
      routePath: props.routePath,
      scheduleName: form.scheduleName,
      accountKey: props.accountKey,
      cadence: form.cadence,
      runTime: form.runTime,
      weekdays: form.weekdays,
      sourceFileMode: props.fileRequirement,
      sourceFile,
      appId: props.executorAppId,
      executorPath: props.executorPath,
      executorToken: props.executorToken,
      requestPayload: buildLocalAutomationScheduleRequestPayload(
        props.configuration,
        props.booleanConfigurationFields,
        booleanConfigurationValues,
      ),
      credentials: {
        username: String(resolvedCredentials.username || ''),
        password: String(resolvedCredentials.password || ''),
      },
      scheduledRun,
    })
    ElMessage.success(sourceFile ? '已为当前 Excel 创建本机定时任务。' : '本机定时任务已创建。')
    scheduleFile.value = null
    if (fileInputRef.value) fileInputRef.value.value = ''
    form.scheduleName = defaultScheduleName.value
    await refreshSchedules()
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : String(error))
  } finally {
    saving.value = false
  }
}

function openFilePicker(): void {
  fileInputRef.value?.click()
}

function handleFileInput(event: Event): void {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0] || null
  if (file) setScheduleFile(file)
}

function handleFileDrop(event: DragEvent): void {
  fileDragging.value = false
  const file = event.dataTransfer?.files?.[0] || null
  if (file) setScheduleFile(file)
}

function setScheduleFile(file: File): void {
  if (!/\.(xlsx|xls|xlsm)$/i.test(file.name)) {
    ElMessage.warning('请选择 .xlsx、.xls 或 .xlsm Excel 文件。')
    return
  }
  if (!file.size) {
    ElMessage.warning('Excel 文件为空，请重新选择。')
    return
  }
  if (file.size > 64 * 1024 * 1024) {
    ElMessage.warning('Excel 文件不能超过 64 MB。')
    return
  }
  scheduleFile.value = file
}

function toggleWeekday(value: number): void {
  form.weekdays = form.weekdays.includes(value)
    ? form.weekdays.filter((weekday) => weekday !== value)
    : [...form.weekdays, value].sort((left, right) => left - right)
}

async function runNow(schedule: LocalAutomationSchedule): Promise<void> {
  await requestLocalAutomationScheduleRunNow(schedule.scheduleId)
  ElMessage.success('任务已进入本机执行队列，最迟 15 秒内开始。')
  dialogOpen.value = false
}

async function toggleSchedule(schedule: LocalAutomationSchedule): Promise<void> {
  await setLocalAutomationScheduleEnabled(schedule.scheduleId, !schedule.enabled)
  await refreshSchedules()
}

async function removeSchedule(schedule: LocalAutomationSchedule): Promise<void> {
  await ElMessageBox.confirm(
    `删除“${schedule.scheduleName}”？该操作只删除本机计划，不删除已有运行结果。`,
    '删除本机定时任务',
    { type: 'warning', confirmButtonText: '删除', cancelButtonText: '取消' },
  )
  await deleteLocalAutomationSchedule(schedule.scheduleId)
  await refreshSchedules()
}

function scheduleStateLabel(schedule: LocalAutomationSchedule): string {
  if (schedule.lastStatus === 'running') return '执行中'
  if (!schedule.enabled) return '已暂停'
  if (schedule.lastStatus === 'failed') return '上次失败'
  if (schedule.lastStatus === 'success') return '正常'
  return '等待执行'
}

function scheduleStateClass(schedule: LocalAutomationSchedule): string {
  if (schedule.lastStatus === 'running') return 'running'
  if (!schedule.enabled) return 'paused'
  if (schedule.lastStatus === 'failed') return 'failed'
  return 'ready'
}

function formatDate(value: string): string {
  if (!value) return '未安排'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return new Intl.DateTimeFormat('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date)
}

function formatSize(size: number): string {
  if (size < 1024) return `${size} B`
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`
  return `${(size / 1024 / 1024).toFixed(1)} MB`
}

function defaultRunTime(): string {
  const next = new Date(Date.now() + 60 * 60 * 1000)
  return `${String(next.getHours()).padStart(2, '0')}:00`
}

function createScheduleId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') return globalThis.crypto.randomUUID()
  return `schedule-${Date.now()}-${Math.random().toString(16).slice(2)}`
}
</script>

<style scoped>
.local-schedule-entry {
  display: inline-flex;
  align-items: center;
  margin: 0;
}

.local-schedule-entry__button {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 32px;
  min-height: 32px;
  border: 1px solid rgba(15, 118, 110, 0.25);
  border-radius: 8px;
  padding: 0 12px;
  background: var(--soft-surface, #ffffff);
  color: var(--el-color-primary, #0f766e);
  font: inherit;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.04);
  transition: all 0.2s cubic-bezier(0.16, 1, 0.3, 1);
  user-select: none;
}

.local-schedule-entry__button:hover:not(:disabled) {
  border-color: #0d9488;
  background: #f0fdfa;
  color: #0f766e;
  transform: translateY(-1px);
  box-shadow: 0 3px 8px rgba(15, 118, 110, 0.12);
}

.local-schedule-entry__button:active:not(:disabled) {
  transform: translateY(0);
  box-shadow: 0 1px 2px rgba(15, 118, 110, 0.08);
}

.local-schedule-entry__button:focus-visible {
  outline: 2px solid #0d9488;
  outline-offset: 2px;
}

.local-schedule-entry__button:disabled {
  border-color: var(--border-color, #e2e8f0);
  background: var(--bg-color, #f8fafc);
  color: var(--text-color-secondary, #94a3b8);
  cursor: not-allowed;
  opacity: 0.65;
  box-shadow: none;
}

.local-schedule-entry__button small {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 18px;
  height: 18px;
  padding: 0 5px;
  border-radius: 999px;
  background: linear-gradient(135deg, #0d9488, #0f766e);
  color: #ffffff;
  font-size: 11px;
  font-weight: 700;
  line-height: 1;
  box-shadow: 0 1px 3px rgba(15, 118, 110, 0.2);
}

/* ════════════ 弹窗容器与几何排版（扩大升级） ════════════ */
:global(.local-schedule-dialog.el-dialog) {
  border-radius: 18px;
  overflow: hidden;
  box-shadow: 0 24px 60px -12px rgba(15, 23, 42, 0.22), 0 0 0 1px rgba(15, 23, 42, 0.06);
}

:global(.local-schedule-dialog .el-dialog__header) {
  margin: 0;
  padding: 22px 28px;
  border-bottom: 1px solid #f1f5f9;
  background: #ffffff;
}

:global(.local-schedule-dialog .el-dialog__body) {
  padding: 0;
}

.local-schedule-dialog__heading {
  display: flex;
  align-items: center;
  gap: 16px;
}

.local-schedule-dialog__icon {
  display: grid;
  width: 48px;
  height: 48px;
  flex: 0 0 48px;
  place-items: center;
  border-radius: 14px;
  background: linear-gradient(135deg, #f0fdfa 0%, #ccfbf1 100%);
  border: 1px solid #99f6e4;
  color: #0f766e;
  font-size: 22px;
  box-shadow: 0 3px 8px rgba(15, 118, 110, 0.1);
}

.local-schedule-dialog__heading h3,
.local-schedule-dialog__heading p {
  margin: 0;
}

.local-schedule-dialog__heading h3 {
  color: #0f172a;
  font-size: 18px;
  font-weight: 700;
  letter-spacing: -0.01em;
}

.local-schedule-dialog__heading p {
  margin-top: 4px;
  color: #64748b;
  font-size: 13px;
  line-height: 1.4;
}

.local-schedule-dialog__body {
  display: grid;
  grid-template-columns: minmax(0, 1.05fr) minmax(0, 1.15fr);
  min-height: 500px;
}

/* ════════════ 左侧配置表单 ════════════ */
.local-schedule-form {
  display: flex;
  flex-direction: column;
  padding: 28px;
  border-right: 1px solid #f1f5f9;
  background: #f8fafc;
}

.local-schedule-form__item {
  margin-top: 14px;
}

.local-schedule-form__item:first-of-type {
  margin-top: 0;
}

.local-schedule-form__label {
  display: block;
  margin-bottom: 7px;
  color: #334155;
  font-size: 13px;
  font-weight: 600;
}

.local-schedule-form__row {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 14px;
  margin-top: 14px;
}

.local-schedule-form__row .local-schedule-form__item {
  margin-top: 0;
}

.local-schedule-form__weekdays {
  display: grid;
  grid-template-columns: repeat(7, 1fr);
  gap: 6px;
  width: 100%;
}

.local-schedule-form__weekdays button {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  height: 36px;
  border: 1px solid #cbd5e1;
  border-radius: 8px;
  background: #ffffff;
  color: #475569;
  font-size: 13px;
  font-weight: 700;
  cursor: pointer;
  transition: all 0.15s cubic-bezier(0.16, 1, 0.3, 1);
  user-select: none;
  padding: 0;
}

.local-schedule-form__weekdays button:hover:not(.active) {
  border-color: #99f6e4;
  background: #f0fdfa;
  color: #0f766e;
  transform: translateY(-1px);
}

.local-schedule-form__weekdays button.active {
  border-color: #0f766e;
  background: linear-gradient(135deg, #0d9488 0%, #0f766e 100%);
  color: #ffffff;
  box-shadow: 0 3px 8px rgba(15, 118, 110, 0.28);
}

/* ════════════ 任务 Excel 文件选择卡片 ════════════ */
.local-schedule-file {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  margin-top: 18px;
  border: 1px solid #ccfbf1;
  border-radius: 12px;
  padding: 14px 16px;
  background: linear-gradient(135deg, #ffffff 0%, #f0fdfa 100%);
  box-shadow: 0 2px 6px rgba(15, 118, 110, 0.05);
  transition: all 0.2s cubic-bezier(0.16, 1, 0.3, 1);
}

.local-schedule-file.is-dragging {
  border-color: #0d9488;
  background: #ecfdf5;
  box-shadow: 0 0 0 3.5px rgba(13, 148, 136, 0.16);
  transform: scale(1.01);
}

.local-schedule-file__main {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
  flex: 1;
}

.local-schedule-file__icon {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 40px;
  height: 40px;
  flex: 0 0 40px;
  border-radius: 10px;
  background: #ecfdf5;
  border: 1px solid #a7f3d0;
  color: #059669;
  font-size: 20px;
}

.local-schedule-file__info {
  display: flex;
  flex-direction: column;
  min-width: 0;
  flex: 1;
}

.local-schedule-file__tag {
  display: block;
  margin-bottom: 2px;
  color: #0f766e;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.02em;
}

.local-schedule-file__info strong {
  display: block;
  max-width: 240px;
  overflow: hidden;
  color: #0f172a;
  font-size: 13px;
  font-weight: 700;
  line-height: 1.4;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.local-schedule-file__info small {
  display: block;
  max-width: 240px;
  margin-top: 2px;
  overflow: hidden;
  color: #64748b;
  font-size: 11px;
  line-height: 1.35;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.local-schedule-file__btn {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 32px;
  font-weight: 600;
}

.local-schedule-file__input {
  display: none;
}

.local-schedule-options {
  margin-top: 18px;
}

.local-schedule-options__item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  border: 1px solid #dbeafe;
  border-radius: 12px;
  padding: 12px 14px;
  background: #ffffff;
}

.local-schedule-options__copy {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 3px;
}

.local-schedule-options__copy strong {
  color: #1e293b;
  font-size: 13px;
  font-weight: 650;
}

.local-schedule-options__copy small {
  color: #64748b;
  font-size: 11px;
  line-height: 1.45;
}

.local-schedule-options__control {
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
  gap: 9px;
  color: #0f766e;
  font-size: 12px;
  font-weight: 600;
}

/* ════════════ 调度提示栏（精练版） ════════════ */
.local-schedule-form__notice {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-top: 18px;
  border: 1px solid #ccfbf1;
  border-left: 3.5px solid #0d9488;
  border-radius: 10px;
  padding: 10px 14px;
  background: #f0fdfa;
  color: #115e59;
  font-size: 12px;
  line-height: 1.5;
}

.local-schedule-form__notice-icon {
  flex: 0 0 auto;
  color: #0d9488;
  font-size: 16px;
  display: flex;
  align-items: center;
  justify-content: center;
}

.local-schedule-form__notice p {
  margin: 0;
}

/* ════════════ 创建主按钮 ════════════ */
.local-schedule-form__save {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  width: 100%;
  height: 42px;
  margin-top: 20px;
  border: 1px solid #0f766e;
  border-radius: 10px;
  background: linear-gradient(135deg, #0d9488 0%, #0f766e 100%);
  color: #ffffff;
  font: inherit;
  font-size: 14px;
  font-weight: 600;
  letter-spacing: 0.01em;
  cursor: pointer;
  box-shadow: 0 4px 14px rgba(15, 118, 110, 0.25);
  transition: all 0.2s cubic-bezier(0.16, 1, 0.3, 1);
  user-select: none;
}

.local-schedule-form__save:hover:not(:disabled) {
  background: linear-gradient(135deg, #14b8a6 0%, #0d9488 100%);
  transform: translateY(-1px);
  box-shadow: 0 6px 18px rgba(15, 118, 110, 0.32);
}

.local-schedule-form__save:active:not(:disabled) {
  transform: translateY(0);
  box-shadow: 0 2px 6px rgba(15, 118, 110, 0.2);
}

.local-schedule-form__save:disabled {
  border-color: #cbd5e1;
  background: #e2e8f0;
  color: #94a3b8;
  cursor: not-allowed;
  opacity: 0.8;
  box-shadow: none;
}

/* ════════════ 右侧已保存计划列表 ════════════ */
.local-schedule-list {
  display: flex;
  flex-direction: column;
  padding: 28px;
  min-width: 0;
  background: #ffffff;
}

.local-schedule-list header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 16px;
}

.local-schedule-list__head-title {
  display: flex;
  align-items: center;
  gap: 10px;
}

.local-schedule-list__head-title span:first-child {
  color: #0f172a;
  font-size: 16px;
  font-weight: 700;
  margin-bottom: 0;
}

.local-schedule-list__badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 22px;
  height: 22px;
  padding: 0 7px;
  border-radius: 999px;
  background: #f1f5f9;
  color: #475569;
  font-size: 11px;
  font-weight: 700;
}

.local-schedule-list__refresh {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  border: 1px solid #e2e8f0;
  border-radius: 8px;
  background: #ffffff;
  color: #64748b;
  cursor: pointer;
  transition: all 0.15s ease;
  padding: 0;
}

.local-schedule-list__refresh:hover:not(:disabled) {
  border-color: #cbd5e1;
  background: #f8fafc;
  color: #0f172a;
}

.local-schedule-list__items {
  display: flex;
  flex-direction: column;
  gap: 12px;
  overflow-y: auto;
  max-height: 440px;
  padding-right: 4px;
}

.local-schedule-list article {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  border: 1px solid #e2e8f0;
  border-radius: 12px;
  padding: 14px 16px;
  background: #ffffff;
  box-shadow: 0 1px 3px rgba(15, 23, 42, 0.03);
  transition: all 0.2s cubic-bezier(0.16, 1, 0.3, 1);
}

.local-schedule-list article:hover {
  border-color: #cbd5e1;
  box-shadow: 0 6px 18px rgba(15, 23, 42, 0.06);
  transform: translateY(-1px);
}

.local-schedule-list__main {
  min-width: 0;
  flex: 1;
}

.local-schedule-list__meta-row {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 5px;
}

.local-schedule-list__cadence-text {
  color: #475569;
  font-size: 12px;
  font-weight: 600;
}

.local-schedule-list__name {
  display: block;
  color: #0f172a;
  font-size: 14px;
  font-weight: 700;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.local-schedule-list__source-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  max-width: 250px;
  margin-top: 5px;
  border: 1px solid #f1f5f9;
  border-radius: 6px;
  padding: 2px 8px;
  background: #f8fafc;
  color: #475569;
  font-size: 11px;
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.local-schedule-list__source-chip :deep(svg) {
  flex: 0 0 auto;
  color: #059669;
  font-size: 12px;
}

.local-schedule-list__next-run {
  display: flex;
  align-items: center;
  gap: 5px;
  margin: 5px 0 0;
  color: #64748b;
  font-size: 12px;
  line-height: 1.4;
}

.local-schedule-list__next-run :deep(svg) {
  flex: 0 0 auto;
  font-size: 13px;
  color: #94a3b8;
}

.local-schedule-list__msg {
  display: block;
  margin: 4px 0 0;
  color: #0d9488;
  font-size: 11px;
  font-style: normal;
  font-weight: 500;
}

.local-schedule-list__state {
  display: inline-flex;
  align-items: center;
  border-radius: 999px;
  padding: 2px 10px;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.01em;
  border: 1px solid transparent;
}

.local-schedule-list__state.ready {
  background: #ecfdf5;
  border-color: #a7f3d0;
  color: #059669;
}

.local-schedule-list__state.running {
  background: #f0fdfa;
  border-color: #99f6e4;
  color: #0d9488;
  animation: local-schedule-pulse 2s cubic-bezier(0.4, 0, 0.6, 1) infinite;
}

.local-schedule-list__state.paused {
  background: #f1f5f9;
  border-color: #e2e8f0;
  color: #64748b;
}

.local-schedule-list__state.failed {
  background: #fef2f2;
  border-color: #fecaca;
  color: #dc2626;
}

.local-schedule-list__actions {
  display: flex;
  flex: 0 0 76px;
  flex-direction: column;
  gap: 6px;
}

.local-schedule-list__actions button {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  height: 28px;
  border: 1px solid #e2e8f0;
  border-radius: 6px;
  background: #ffffff;
  color: #334155;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  transition: all 0.15s ease;
  user-select: none;
  padding: 0 4px;
}

.local-schedule-list__actions button.btn-run {
  border-color: #ccfbf1;
  background: #f0fdfa;
  color: #0f766e;
}

.local-schedule-list__actions button.btn-run:hover:not(:disabled) {
  border-color: #99f6e4;
  background: #ccfbf1;
  color: #0b5f59;
  transform: translateY(-1px);
}

.local-schedule-list__actions button.btn-toggle:hover:not(:disabled) {
  border-color: #cbd5e1;
  background: #f8fafc;
  color: #0f172a;
}

.local-schedule-list__actions button.btn-delete {
  border-color: transparent;
  background: transparent;
  color: #dc2626;
}

.local-schedule-list__actions button.btn-delete:hover:not(:disabled) {
  border-color: #fee2e2;
  background: #fef2f2;
  color: #b91c1c;
}

.local-schedule-list__actions button:disabled {
  cursor: not-allowed;
  opacity: 0.45;
}

.local-schedule-list__empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  min-height: 320px;
  border: 1px dashed #cbd5e1;
  border-radius: 14px;
  background: #f8fafc;
  color: #64748b;
  text-align: center;
  padding: 32px;
}

.local-schedule-list__empty-icon {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 56px;
  height: 56px;
  border-radius: 16px;
  background: #ffffff;
  border: 1px solid #e2e8f0;
  color: #94a3b8;
  font-size: 26px;
  box-shadow: 0 2px 6px rgba(15, 23, 42, 0.04);
}

.local-schedule-list__empty strong {
  color: #334155;
  font-size: 15px;
  font-weight: 700;
}

.local-schedule-list__empty p {
  margin: 0;
  color: #94a3b8;
  font-size: 13px;
  line-height: 1.5;
}

.spin {
  animation: local-schedule-spin 0.8s linear infinite;
}

@keyframes local-schedule-spin {
  to { transform: rotate(360deg); }
}

@keyframes local-schedule-pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.6; }
}

/* ════════════ 暗黑模式 Dark Mode 深度适配 ════════════ */
:global(html.dark .local-schedule-dialog.el-dialog) {
  background: #141414;
  border: 1px solid #3d3d3f;
  box-shadow: 0 24px 60px -12px rgba(0, 0, 0, 0.8);
}

:global(html.dark .local-schedule-dialog .el-dialog__header) {
  background: #141414;
  border-bottom-color: #2a2a2a;
}

:global(html.dark .local-schedule-dialog .el-dialog__title),
:global(html.dark .local-schedule-dialog__heading h3) {
  color: #e5eaf3;
}

:global(html.dark .local-schedule-dialog__heading p) {
  color: #a3a6ad;
}

:global(html.dark .local-schedule-dialog__icon) {
  background: rgba(15, 118, 110, 0.2);
  border-color: rgba(15, 118, 110, 0.4);
  color: #2dd4bf;
}

:global(html.dark .local-schedule-entry__button) {
  border-color: #3d3d3f;
  background: #1f1f1f;
  color: #2dd4bf;
}

:global(html.dark .local-schedule-entry__button:hover:not(:disabled)) {
  border-color: rgba(15, 118, 110, 0.6);
  background: rgba(15, 118, 110, 0.16);
  color: #5eead4;
}

:global(html.dark .local-schedule-entry__button:disabled) {
  border-color: #2a2a2a;
  background: #141414;
  color: #64748b;
}

:global(html.dark .local-schedule-form) {
  background: #18181b;
  border-right-color: #2a2a2a;
}

:global(html.dark .local-schedule-file) {
  background: #1f1f1f;
  border-color: rgba(15, 118, 110, 0.3);
}

:global(html.dark .local-schedule-file.is-dragging) {
  border-color: #14b8a6;
  background: rgba(15, 118, 110, 0.2);
}

:global(html.dark .local-schedule-file__icon) {
  background: rgba(16, 185, 129, 0.16);
  border-color: rgba(16, 185, 129, 0.3);
  color: #34d399;
}

:global(html.dark .local-schedule-file__tag) {
  color: #2dd4bf;
}

:global(html.dark .local-schedule-file__info strong) {
  color: #e5eaf3;
}

:global(html.dark .local-schedule-file__info small) {
  color: #a3a6ad;
}

:global(html.dark .local-schedule-options__item) {
  border-color: #3d3d3f;
  background: #1f1f1f;
}

:global(html.dark .local-schedule-options__copy strong) {
  color: #e5eaf3;
}

:global(html.dark .local-schedule-options__copy small) {
  color: #a3a6ad;
}

:global(html.dark .local-schedule-options__control) {
  color: #2dd4bf;
}

:global(html.dark .local-schedule-form__label) {
  color: #cfd3dc;
}

:global(html.dark .local-schedule-form__weekdays button) {
  background: #1f1f1f;
  border-color: #3d3d3f;
  color: #cfd3dc;
}

:global(html.dark .local-schedule-form__weekdays button:hover:not(.active)) {
  border-color: rgba(15, 118, 110, 0.5);
  background: rgba(15, 118, 110, 0.15);
  color: #2dd4bf;
}

:global(html.dark .local-schedule-form__notice) {
  background: rgba(15, 118, 110, 0.12);
  border-color: rgba(15, 118, 110, 0.3);
  border-left-color: #0d9488;
  color: #5eead4;
}

:global(html.dark .local-schedule-form__notice-icon) {
  color: #2dd4bf;
}

:global(html.dark .local-schedule-list) {
  background: #141414;
}

:global(html.dark .local-schedule-list header strong),
:global(html.dark .local-schedule-list__head-title span:first-child) {
  color: #e5eaf3;
}

:global(html.dark .local-schedule-list__badge) {
  background: #1f1f1f;
  color: #a3a6ad;
}

:global(html.dark .local-schedule-list__refresh) {
  background: #1f1f1f;
  border-color: #3d3d3f;
  color: #cfd3dc;
}

:global(html.dark .local-schedule-list article) {
  background: #1a1a1e;
  border-color: #2a2a2a;
}

:global(html.dark .local-schedule-list article:hover) {
  border-color: #3d3d3f;
  box-shadow: 0 6px 18px rgba(0, 0, 0, 0.45);
}

:global(html.dark .local-schedule-list__name) {
  color: #e5eaf3;
}

:global(html.dark .local-schedule-list__cadence-text),
:global(html.dark .local-schedule-list__next-run) {
  color: #a3a6ad;
}

:global(html.dark .local-schedule-list__source-chip) {
  background: #1f1f1f;
  border-color: #2a2a2a;
  color: #cfd3dc;
}

:global(html.dark .local-schedule-list__msg) {
  color: #2dd4bf;
}

:global(html.dark .local-schedule-list__state.ready) {
  background: rgba(16, 185, 129, 0.16);
  border-color: rgba(16, 185, 129, 0.3);
  color: #6ee7b7;
}

:global(html.dark .local-schedule-list__state.running) {
  background: rgba(13, 148, 136, 0.16);
  border-color: rgba(13, 148, 136, 0.3);
  color: #5eead4;
}

:global(html.dark .local-schedule-list__state.paused) {
  background: rgba(100, 116, 139, 0.16);
  border-color: rgba(100, 116, 139, 0.3);
  color: #94a3b8;
}

:global(html.dark .local-schedule-list__state.failed) {
  background: rgba(239, 68, 68, 0.16);
  border-color: rgba(239, 68, 68, 0.3);
  color: #fca5a5;
}

:global(html.dark .local-schedule-list__actions button) {
  background: #1f1f1f;
  border-color: #3d3d3f;
  color: #cfd3dc;
}

:global(html.dark .local-schedule-list__actions button.btn-run) {
  background: rgba(15, 118, 110, 0.18);
  border-color: rgba(15, 118, 110, 0.35);
  color: #2dd4bf;
}

:global(html.dark .local-schedule-list__empty) {
  background: #18181b;
  border-color: #2a2a2a;
}

:global(html.dark .local-schedule-list__empty-icon) {
  background: #1f1f1f;
  border-color: #2a2a2a;
  color: #71717a;
}

:global(html.dark .local-schedule-list__empty strong) {
  color: #cfd3dc;
}

:global(html.dark .local-schedule-list__empty p) {
  color: #71717a;
}

@media (max-width: 768px) {
  .local-schedule-dialog__body {
    grid-template-columns: 1fr;
  }

  .local-schedule-form {
    border-right: 0;
    border-bottom: 1px solid #e2e8f0;
  }

  .local-schedule-file {
    align-items: flex-start;
    flex-direction: column;
  }

  .local-schedule-file__btn {
    width: 100%;
  }
}
</style>
