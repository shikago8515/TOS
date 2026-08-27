<template>
  <div class="history-view">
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
                  @click="$emit('downloadFile', file)"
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
          <header class="side-card__header">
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
          <header class="side-card__header">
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
                @click="$emit('downloadFile', file)"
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
  </div>
</template>

<script setup lang="ts">
import AppIcon from '../../../../shared/ui/AppIcon.vue'

export type ResultFile = {
  id: number
  fileRole: string
  fileName: string
  downloadPath: string
}

export type ScheduleJob = {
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

export type Metric = {
  label: string
  value: string | number
  note: string
  icon: string
  tone: 'blue' | 'green' | 'purple' | 'orange'
}

defineProps<{
  metrics: Metric[]
  jobs: ScheduleJob[]
  loading?: boolean
  latestJob?: ScheduleJob | null
  successfulJobCount: number
  partialJobCount: number
  failedJobCount: number
}>()

defineEmits<{
  downloadFile: [file: ResultFile]
}>()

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

function numberValue(value: unknown): number {
  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 0
}
</script>

<style scoped>
.history-view {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  gap: 14px;
  overflow: hidden;
}

.metric-grid {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 12px;
  flex-shrink: 0;
}

.metric-card {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 14px;
  border: 1px solid #e2e8f0;
  border-radius: 12px;
  background: #ffffff;
  box-shadow: 0 2px 8px rgba(15, 23, 42, 0.03);
}

.metric-card__icon {
  display: grid;
  width: 38px;
  height: 38px;
  place-items: center;
  border-radius: 10px;
  flex-shrink: 0;
}

.metric-card__icon--blue {
  background: #e0f2fe;
  color: #0284c7;
}

.metric-card__icon--green {
  background: #dcfce7;
  color: #15803d;
}

.metric-card__icon--purple {
  background: #f3e8ff;
  color: #7e22ce;
}

.metric-card__icon--orange {
  background: #ffedd5;
  color: #c2410c;
}

.metric-card div {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.metric-card span {
  color: #64748b;
  font-size: 11px;
}

.metric-card strong {
  color: #0f172a;
  font-size: 18px;
  font-weight: 700;
  line-height: 1.2;
}

.metric-card small {
  color: #94a3b8;
  font-size: 10px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.history-layout {
  display: grid;
  grid-template-columns: minmax(0, 1.4fr) minmax(280px, 0.6fr);
  gap: 14px;
  flex: 1 1 auto;
  min-height: 0;
  overflow: hidden;
}

.result-panel {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  border: 1px solid #e2e8f0;
  border-radius: 14px;
  background: #ffffff;
  box-shadow: 0 4px 16px rgba(15, 23, 42, 0.04);
  overflow: hidden;
}

.panel__header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px 16px;
  border-bottom: 1px solid #edf1f5;
  background: #fafcff;
}

.panel__header h3 {
  margin: 0;
  color: #1e293b;
  font-size: 14px;
  font-weight: 700;
}

.panel__header p {
  margin: 2px 0 0;
  color: #64748b;
  font-size: 11px;
}

.count-chip {
  padding: 2px 8px;
  border-radius: 999px;
  background: #f1f5f9;
  color: #475569;
  font-size: 11px;
  font-weight: 700;
}

.history-list {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  scrollbar-color: #cbd5e1 transparent;
  scrollbar-width: thin;
}

.history-item {
  padding: 12px;
  border: 1px solid #e2e8f0;
  border-radius: 10px;
  background: #f8fafc;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.history-item__time {
  display: flex;
  align-items: center;
  gap: 6px;
  color: #64748b;
  font-size: 11px;
}

.status-badge {
  margin-left: auto;
  padding: 2px 6px;
  border-radius: 4px;
  font-size: 10px;
  font-weight: 700;
}

.status-badge--success {
  background: #dcfce7;
  color: #15803d;
}

.status-badge--partial {
  background: #fef9c3;
  color: #854d0e;
}

.status-badge--failed {
  background: #fee2e2;
  color: #b91c1c;
}

.status-badge--running,
.status-badge--claimed,
.status-badge--queued,
.status-badge--finalizing {
  background: #e0f2fe;
  color: #0284c7;
}

.history-item__main {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 12px;
}

.history-item__main strong {
  color: #0f172a;
  font-size: 13px;
}

.history-item__main p {
  margin: 2px 0 0;
  color: #64748b;
  font-size: 11px;
}

.history-item__numbers {
  display: flex;
  gap: 10px;
  background: #ffffff;
  padding: 6px 10px;
  border-radius: 6px;
  border: 1px solid #edf2f7;
  flex-shrink: 0;
}

.history-item__numbers span {
  display: flex;
  flex-direction: column;
  align-items: center;
  font-size: 10px;
  color: #64748b;
}

.history-item__numbers b {
  color: #0f172a;
  font-size: 13px;
}

.history-item__footer {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  border-top: 1px dashed #e2e8f0;
  padding-top: 8px;
}

.file-pending {
  color: #94a3b8;
  font-size: 11px;
}

.file-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.file-actions--column {
  flex-direction: column;
  align-items: stretch;
}

.file-actions button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  padding: 5px 10px;
  border: 1px solid #bae6fd;
  border-radius: 6px;
  background: #f0f9ff;
  color: #0284c7;
  font-size: 11px;
  font-weight: 700;
  cursor: pointer;
  transition: all 0.15s ease;
}

.file-actions button:hover {
  background: #e0f2fe;
  border-color: #7dd3fc;
}

.history-side {
  display: flex;
  flex-direction: column;
  gap: 14px;
  min-height: 0;
  overflow-y: auto;
}

.history-summary,
.latest-card {
  border: 1px solid #e2e8f0;
  border-radius: 14px;
  background: #ffffff;
  box-shadow: 0 4px 16px rgba(15, 23, 42, 0.04);
  overflow: hidden;
}

.side-card__header {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 12px 14px;
  border-bottom: 1px solid #edf1f5;
  background: #fafcff;
}

.side-card__header > span {
  display: grid;
  width: 30px;
  height: 30px;
  place-items: center;
  border-radius: 6px;
  background: #e0f2fe;
  color: #0284c7;
  flex-shrink: 0;
}

.side-card__header h3 {
  margin: 0;
  color: #1e293b;
  font-size: 13px;
  font-weight: 700;
}

.side-card__header p {
  margin: 1px 0 0;
  color: #64748b;
  font-size: 10px;
}

.history-summary__body {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  padding: 14px;
  gap: 8px;
  text-align: center;
}

.history-summary__body div {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.history-summary__body span {
  color: #64748b;
  font-size: 11px;
}

.history-summary__body strong {
  color: #0f172a;
  font-size: 16px;
}

.danger-text {
  color: #ef4444 !important;
}

.latest-card__body {
  padding: 14px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.latest-card__body strong {
  color: #0f172a;
  font-size: 13px;
}

.latest-card__body small {
  color: #64748b;
  font-size: 11px;
}

.latest-card__body dl {
  margin: 0;
  display: grid;
  grid-template-columns: 1fr 1fr;
  padding: 8px;
  background: #f8fafc;
  border-radius: 6px;
  font-size: 11px;
}

.latest-card__body dt {
  color: #64748b;
}

.latest-card__body dd {
  margin: 0;
  color: #0f172a;
  font-weight: 700;
}

.empty-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 40px 20px;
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

@media (max-width: 820px) {
  .metric-grid {
    grid-template-columns: repeat(2, 1fr);
  }
  .history-layout {
    grid-template-columns: 1fr;
  }
}
</style>
