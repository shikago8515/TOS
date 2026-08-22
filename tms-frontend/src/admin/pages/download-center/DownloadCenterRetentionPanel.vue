<template>
  <section class="retention-panel" v-loading="loading">
    <el-tabs v-model="activePane" stretch>
      <el-tab-pane label="运行状态" name="status">
        <div class="retention-policy-card">
          <div class="retention-policy-card__status">
            <strong>当前策略</strong>
            <div>
              <el-tag :type="settings.enabled ? 'success' : 'info'" size="small" effect="light">
                {{ settings.enabled ? '已启用' : '未启用' }}
              </el-tag>
              <el-tag v-if="settings.dryRun" type="warning" size="small" effect="light">
                预演模式
              </el-tag>
            </div>
          </div>
          <p>保留 {{ settings.retentionDays }} 天，仅处理已结束任务。</p>
          <span>运行中、部分完成和可恢复批次不会删除。</span>
        </div>

        <div class="retention-panel__metrics">
          <div>
            <span>到期记录</span>
            <b>{{ preview.eligibleActivityCount }}</b>
          </div>
          <div>
            <span>到期批次</span>
            <b>{{ preview.eligibleBatchCount }}</b>
          </div>
          <div>
            <span>到期文件</span>
            <b>{{ preview.eligibleFileCount }}</b>
          </div>
          <div>
            <span>预计释放</span>
            <b>{{ formatBytes(preview.releasableBytes) }}</b>
          </div>
          <div class="retention-panel__metric-wide" :class="{ 'is-danger': cleanupFailedCount > 0 }">
            <span>MinIO 清理失败</span>
            <b>{{ cleanupFailedCount }}</b>
          </div>
        </div>

        <div class="retention-last-run" :class="{ 'is-danger': lastRun?.status === 'failed' }">
          <span>最近执行</span>
          <b>{{ lastRunText }}</b>
          <small v-if="lastRunDetail">{{ lastRunDetail }}</small>
        </div>

        <div class="retention-panel__actions">
          <el-button :icon="Refresh" :loading="loading" @click="loadStatus">刷新状态</el-button>
          <el-button :icon="Setting" @click="openSettings">策略设置</el-button>
          <el-button
            type="primary"
            :icon="Delete"
            :loading="running || lastRunIsRunning"
            :disabled="lastRunIsRunning || preview.eligibleActivityCount + preview.eligibleBatchCount === 0"
            @click="runNow"
          >
            {{ settings.dryRun ? '立即预演' : '立即清理' }}
          </el-button>
        </div>
      </el-tab-pane>

      <el-tab-pane label="策略设置" name="settings">
        <el-alert
          title="保存设置只会重新安排下次扫描，不会立即删除；需要马上执行时，请返回运行状态并点击立即清理。"
          type="warning"
          :closable="false"
          show-icon
        />
        <el-form class="retention-form" label-position="top">
          <el-form-item label="自动清理">
            <div class="retention-form__switch-row">
              <el-switch v-model="form.enabled" />
              <span>{{ form.enabled ? '按扫描周期自动执行' : '仅允许管理员手动执行' }}</span>
            </div>
          </el-form-item>
          <el-form-item label="文件保留天数">
            <el-input-number v-model="form.retentionDays" :min="1" :max="3650" />
            <span class="retention-form__hint">建议 60 天</span>
          </el-form-item>
          <el-form-item label="扫描间隔">
            <el-select v-model="form.scanIntervalSeconds" class="retention-form__control">
              <el-option label="每 5 分钟" :value="300" />
              <el-option label="每 30 分钟" :value="1800" />
              <el-option label="每小时" :value="3600" />
              <el-option label="每天" :value="86400" />
            </el-select>
          </el-form-item>
          <el-form-item label="单批处理数量">
            <el-input-number
              v-model="form.batchSize"
              class="retention-form__control"
              :min="10"
              :max="1000"
              :step="50"
            />
          </el-form-item>
          <el-form-item label="预演模式">
            <div class="retention-form__switch-row">
              <el-switch v-model="form.dryRun" />
              <span>开启时只统计，不删除 MySQL 和 MinIO</span>
            </div>
          </el-form-item>
        </el-form>
        <div class="retention-form__actions">
          <el-button @click="activePane = 'status'">取消</el-button>
          <el-button type="primary" :loading="saving" @click="saveSettings">保存设置</el-button>
        </div>
      </el-tab-pane>
    </el-tabs>
  </section>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue'
import { Delete, Refresh, Setting } from '@element-plus/icons-vue'
import { ElMessage, ElMessageBox } from 'element-plus'

import {
  fetchDownloadCenterRetentionStatus,
  runDownloadCenterRetentionNow,
  updateDownloadCenterRetentionSettings,
  type DownloadCenterRetentionPreview,
  type DownloadCenterRetentionRun,
  type DownloadCenterRetentionSettings,
} from '../../api/downloadCenterRetentionApi'
import {
  formatRetentionRunSummary,
  isRetentionRunActive,
} from './retentionPresentation'

const emit = defineEmits<{ refreshed: [] }>()

const defaultSettings: DownloadCenterRetentionSettings = {
  enabled: false,
  retentionDays: 60,
  scanIntervalSeconds: 3600,
  batchSize: 500,
  dryRun: true,
}
const defaultPreview: DownloadCenterRetentionPreview = {
  eligibleActivityCount: 0,
  eligibleBatchCount: 0,
  eligibleFileCount: 0,
  releasableBytes: 0,
}

const loading = ref(false)
const running = ref(false)
const saving = ref(false)
const activePane = ref<'status' | 'settings'>('status')
const settings = reactive({ ...defaultSettings })
const form = reactive({ ...defaultSettings })
const preview = reactive({ ...defaultPreview })
const lastRun = ref<DownloadCenterRetentionRun | null>(null)
const cleanupFailedCount = ref(0)
let statusPollTimer: number | undefined

const lastRunText = computed(() => formatRetentionRunSummary(lastRun.value))
const lastRunIsRunning = computed(() => isRetentionRunActive(lastRun.value))
const lastRunDetail = computed(() => {
  const run = lastRun.value
  if (!run) return ''
  if (run.status === 'running') return '任务正在后台执行，完成后这里会自动更新。'
  if (run.status === 'dry-run') return '本次仅统计到期数据，没有删除 MySQL 记录或 MinIO 文件。'
  const deletedActivities = Number(run.deleted_activity_count || 0)
  const deletedFiles = Number(run.deleted_file_count || 0)
  if (run.status === 'success') {
    return `已清理 ${deletedActivities} 条记录、${deletedFiles} 个文件。`
  }
  if (run.status === 'failed') {
    const deletionText = deletedActivities + deletedFiles > 0
      ? `已处理 ${deletedActivities} 条记录、${deletedFiles} 个文件，请检查后续状态。`
      : '未删除任何记录或文件。'
    return `本次执行失败，${deletionText}`
  }
  return ''
})

async function loadStatus(): Promise<void> {
  loading.value = true
  try {
    const payload = await fetchDownloadCenterRetentionStatus()
    Object.assign(settings, defaultSettings, payload.settings || {})
    Object.assign(preview, defaultPreview, payload.preview || {})
    lastRun.value = payload.lastRun || null
    cleanupFailedCount.value = Number(payload.cleanupQueue?.failed_count || 0)
    scheduleStatusPoll()
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '自动清理状态读取失败。')
  } finally {
    loading.value = false
  }
}

function clearStatusPoll(): void {
  if (statusPollTimer !== undefined) {
    window.clearTimeout(statusPollTimer)
    statusPollTimer = undefined
  }
}

function scheduleStatusPoll(): void {
  clearStatusPoll()
  if (!lastRunIsRunning.value) return
  statusPollTimer = window.setTimeout(() => {
    void loadStatus()
  }, 2000)
}

function openSettings(): void {
  Object.assign(form, settings)
  activePane.value = 'settings'
}

async function saveSettings(): Promise<void> {
  saving.value = true
  try {
    const payload = await updateDownloadCenterRetentionSettings({ ...form })
    Object.assign(settings, payload.settings)
    activePane.value = 'status'
    ElMessage.success('文件保留策略已保存。')
    await loadStatus()
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '文件保留策略保存失败。')
  } finally {
    saving.value = false
  }
}

async function runNow(): Promise<void> {
  try {
    if (!settings.dryRun) {
      await ElMessageBox.confirm(
        `将删除超过 ${settings.retentionDays} 天的终态记录及关联文件。删除后不可恢复，是否继续？`,
        '确认立即清理',
        { type: 'warning', confirmButtonText: '确认清理', cancelButtonText: '取消' },
      )
    }
    running.value = true
    const result = await runDownloadCenterRetentionNow()
    if (result.status === 'busy') {
      ElMessage.warning('已有清理任务正在运行。')
    } else if (result.status === 'syncing') {
      ElMessage.info('历史批次文件索引正在补齐，请稍后再次执行。')
    } else if (settings.dryRun) {
      ElMessage.success('预演完成，没有删除任何数据。')
    } else {
      ElMessage.success(
        `清理完成：删除 ${result.deletedActivityCount || 0} 条记录，排队清理 ${result.cleanupQueuedCount || 0} 个对象。`,
      )
      emit('refreshed')
    }
    await loadStatus()
  } catch (error) {
    if (error !== 'cancel') {
      ElMessage.error(error instanceof Error ? error.message : '自动清理执行失败。')
    }
  } finally {
    running.value = false
  }
}

function formatBytes(value: number): string {
  const bytes = Math.max(0, Number(value || 0))
  if (bytes < 1024) return `${bytes} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let size = bytes / 1024
  let unitIndex = 0
  while (size >= 1024 && unitIndex < units.length - 1) {
    size /= 1024
    unitIndex += 1
  }
  return `${size.toFixed(size >= 10 ? 1 : 2)} ${units[unitIndex]}`
}

onMounted(loadStatus)
onBeforeUnmount(clearStatusPoll)
</script>

<style scoped>
.retention-panel {
  min-height: 100%;
  padding: 8px 20px 20px;
  background: var(--el-bg-color);
}

.retention-policy-card {
  margin-top: 6px;
  padding: 16px;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 10px;
  background: var(--el-fill-color-extra-light);
}

.retention-policy-card__status,
.retention-panel__actions,
.retention-form__switch-row,
.retention-form__actions {
  display: flex;
  align-items: center;
}

.retention-policy-card__status {
  justify-content: space-between;
  gap: 12px;
}

.retention-policy-card__status > div {
  display: flex;
  align-items: center;
  gap: 6px;
}

.retention-policy-card__status strong {
  color: var(--el-text-color-primary);
  font-size: 15px;
}

.retention-policy-card p {
  margin: 14px 0 4px;
  color: var(--el-text-color-primary);
  font-size: 14px;
  font-weight: 700;
}

.retention-policy-card > span,
.retention-panel__metrics span,
.retention-form__hint,
.retention-form__switch-row span {
  color: var(--el-text-color-secondary);
  font-size: 12px;
}

.retention-panel__metrics {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
  margin-top: 14px;
}

.retention-panel__metrics > div {
  display: grid;
  min-height: 78px;
  align-content: center;
  gap: 6px;
  padding: 12px 14px;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 8px;
  background: var(--el-bg-color);
}

.retention-panel__metrics > .retention-panel__metric-wide {
  min-height: 64px;
  grid-column: 1 / -1;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
}

.retention-panel__metrics b {
  color: var(--el-text-color-primary);
  font-size: 21px;
  font-variant-numeric: tabular-nums;
}

.retention-panel__metrics .is-danger b {
  color: var(--el-color-danger);
}

.retention-last-run {
  display: grid;
  gap: 5px;
  margin-top: 14px;
  padding: 12px 14px;
  border-radius: 8px;
  background: var(--el-fill-color-light);
}

.retention-last-run span {
  color: var(--el-text-color-secondary);
  font-size: 12px;
}

.retention-last-run b {
  overflow: hidden;
  color: var(--el-text-color-regular);
  font-size: 12px;
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.retention-last-run small {
  color: var(--el-text-color-secondary);
  font-size: 12px;
  line-height: 1.55;
}

.retention-last-run.is-danger {
  background: var(--el-color-danger-light-9);
}

.retention-last-run.is-danger b,
.retention-last-run.is-danger small {
  color: var(--el-color-danger);
}

.retention-panel__actions {
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 18px;
}

.retention-panel__actions :deep(.el-button) {
  flex: 1 1 calc(50% - 4px);
  margin-left: 0;
}

.retention-panel__actions :deep(.el-button:last-child) {
  flex-basis: 100%;
}

.retention-form {
  margin-top: 18px;
  padding: 0 2px;
}

.retention-form :deep(.el-form-item) {
  margin-bottom: 20px;
}

.retention-form__switch-row {
  width: 100%;
  justify-content: space-between;
  gap: 16px;
}

.retention-form__control {
  width: 100%;
}

.retention-form__hint {
  margin-left: 10px;
}

.retention-form__actions {
  justify-content: flex-end;
  gap: 8px;
  padding-top: 14px;
  border-top: 1px solid var(--el-border-color-lighter);
}

.retention-panel :deep(.el-tabs__header) {
  margin-bottom: 14px;
}

.retention-panel :deep(.el-alert) {
  align-items: flex-start;
  border: 1px solid var(--el-color-warning-light-7);
}

@media (max-width: 420px) {
  .retention-panel {
    padding-inline: 14px;
  }
}
</style>
