<template>
  <aside class="automatic-rail" aria-label="自动分析">
    <header class="automatic-rail__header">
      <div class="rail-title-box">
        <span class="rail-title"><i class="status-dot" aria-hidden="true" /> 自动分析</span>
      </div>
      <button type="button" class="icon-refresh-btn" :disabled="loading" aria-label="刷新自动分析" @click="$emit('refresh')">
        <ElIcon :class="{ 'is-loading': loading }"><Refresh /></ElIcon>
      </button>
    </header>

    <div class="automatic-rail__scroll">
      <section class="analysis-scope">
        <strong class="analysis-scope__title">{{ subjectLabel }}</strong>
        <small class="analysis-scope__time" v-if="analysis?.generatedAt">更新于 {{ formatMonitorTime(analysis.generatedAt) }}</small>
        <small class="analysis-scope__time" v-else>等待结构化遥测数据</small>
      </section>

      <div v-if="errorMessage" class="analysis-error" role="alert">
        <ElIcon><Warning /></ElIcon>{{ errorMessage }}
      </div>

      <section class="analysis-metrics" aria-label="运行摘要">
        <article class="metric-card">
          <span class="metric-label">7 日运行</span>
          <strong class="metric-value">{{ analysis?.totalRuns || 0 }}</strong>
        </article>
        <article class="metric-card" :data-tone="analysis?.failureRuns ? 'danger' : 'neutral'">
          <span class="metric-label">需要关注</span>
          <strong class="metric-value">{{ analysis?.failureRuns || 0 }}</strong>
        </article>
        <article class="metric-card" :data-tone="successRate !== '—' && successRate !== '0%' ? 'success' : 'neutral'">
          <span class="metric-label">成功率</span>
          <strong class="metric-value">{{ successRate }}</strong>
        </article>
      </section>

      <p v-if="analysis?.truncated" class="analysis-scan-notice" role="status">
        当前为前 {{ analysis.scannedRuns }} 条扫描结果（共 {{ analysis.totalMatchingRuns }} 条）。
      </p>

      <section class="analysis-section">
        <header class="section-head">
          <strong>运行趋势</strong>
          <small>每日运行 / 错误</small>
        </header>
        <div v-if="hasTrendData" class="trend-chart" role="img" :aria-label="trendAriaLabel">
          <div v-for="item in analysis?.dailyTrend" :key="item.date" class="trend-day">
            <span class="trend-bar">
              <i :style="{ height: `${barHeight(item.totalRuns)}%` }" />
              <b :style="{ height: `${barHeight(item.failureRuns)}%` }" />
            </span>
            <small>{{ item.date.slice(5) }}</small>
          </div>
        </div>
        <p v-else class="analysis-empty">暂无趋势数据</p>
      </section>

      <section class="analysis-section">
        <header class="section-head">
          <strong>主要错误模块</strong>
          <small>最近 7 日</small>
        </header>
        <ol v-if="analysis?.topFailureModules.length" class="rank-list">
          <li v-for="item in analysis.topFailureModules.slice(0, 5)" :key="item.moduleId">
            <span class="module-name" :title="item.moduleId">{{ item.moduleId }}</span>
            <b class="fail-count">{{ item.count }} 次</b>
          </li>
        </ol>
        <p v-else class="analysis-empty">未发现模块级错误聚集</p>
      </section>

      <section class="analysis-section">
        <header class="section-head">
          <strong>最近异常</strong>
          <small v-if="analysis?.recentFailures.length">{{ analysis.recentFailures.length }} 条</small>
        </header>
        <div v-if="analysis?.recentFailures.length" class="failure-list">
          <article v-for="run in analysis.recentFailures.slice(0, 4)" :key="run.canonicalRunKey || run.runId">
            <span class="failure-status" :data-status="run.status">{{ run.status }}</span>
            <div class="failure-info">
              <strong :title="run.moduleId || run.runId">{{ run.moduleId || run.runId }}</strong>
              <small :title="run.message || run.completionReason || ''">{{ run.message || run.completionReason || '无补充说明' }}</small>
              <time>{{ formatMonitorTime(run.finishedAt || run.lastEventAt || run.startedAt) }}</time>
            </div>
          </article>
        </div>
        <p v-else class="analysis-empty">当前范围没有异常运行</p>
      </section>

      <section class="analysis-section">
        <header class="section-head">
          <strong>小助手设备</strong>
          <small>{{ devices.length }} 台</small>
        </header>
        <div v-if="devices.length" class="device-list">
          <article v-for="device in devices.slice(0, 8)" :key="device.bindingId">
            <i class="device-dot" :data-recent="isDeviceRecentlySeen(device)" aria-hidden="true" />
            <div class="device-info">
              <strong :title="device.deviceLabel">{{ device.deviceLabel }}</strong>
              <small :title="device.deviceId">{{ shortDeviceId(device.deviceId) }} · {{ device.appVersion || '版本未知' }}</small>
            </div>
            <span class="device-status">{{ devicePresenceLabel([device]) }}</span>
          </article>
        </div>
        <p v-else class="analysis-empty">暂无已绑定小助手</p>
      </section>

      <section class="analysis-suggestion">
        <div class="suggestion-head">
          <ElIcon><MagicStick /></ElIcon>
          <span>AI 建议</span>
        </div>
        <p>{{ analysisSuggestion(analysis, devices) }}</p>
      </section>

      <details class="analysis-policy">
        <summary>数据与取证边界说明</summary>
        <p>自动分析默认仅读取服务端结构化运行遥测。只有管理员明确询问日志且具备权限时，诊断服务才会校验当前账号唯一在线的小助手并发起受审计取证；聊天历史只保存证据引用，不保存原始日志。</p>
      </details>
    </div>
  </aside>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { MagicStick, Refresh, Warning } from '@element-plus/icons-vue'
import { ElIcon } from 'element-plus'

import type { IdentityAdminDevice } from '../../../api/identityAdminApi'
import type { MonitorAutomaticAnalysis } from '../runMonitorTypes'
import {
  analysisSuggestion,
  devicePresenceLabel,
  formatMonitorTime,
  isDeviceRecentlySeen,
} from '../userMonitorModel'

defineOptions({ name: 'UserAutomaticAnalysisRail' })
const props = defineProps<{
  subjectLabel: string
  analysis: MonitorAutomaticAnalysis | null
  devices: IdentityAdminDevice[]
  loading: boolean
  errorMessage: string
}>()
defineEmits<{ refresh: [] }>()

const maxTrend = computed(() => Math.max(1, ...(props.analysis?.dailyTrend.map((item) => item.totalRuns) || [1])))
const hasTrendData = computed(() => Boolean(props.analysis?.dailyTrend.some((item) => item.totalRuns > 0)))
const successRate = computed(() => {
  const total = props.analysis?.totalRuns || 0
  if (!total) return '—'
  return `${Math.max(0, Math.round(((total - (props.analysis?.failureRuns || 0)) / total) * 100))}%`
})
const trendAriaLabel = computed(() => (props.analysis?.dailyTrend || [])
  .map((item) => `${item.date} ${item.totalRuns} 次运行，${item.failureRuns} 次错误`).join('；'))

function barHeight(value: number): number { return value ? Math.max(8, Math.round((value / maxTrend.value) * 100)) : 0 }
function shortDeviceId(id: string): string {
  if (!id) return ''
  return id.length > 12 ? `${id.slice(0, 8)}…` : id
}
</script>

<style scoped>
.automatic-rail {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  border-left: 1px solid var(--monitor-border);
  background: var(--monitor-sidebar);
}
.automatic-rail__header {
  display: flex;
  height: 52px;
  flex: 0 0 auto;
  align-items: center;
  justify-content: space-between;
  padding: 0 16px;
  border-bottom: 1px solid var(--monitor-border);
}
.rail-title-box {
  display: flex;
  align-items: center;
}
.rail-title {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  color: var(--monitor-text);
  font-size: 13px;
  font-weight: 700;
}
.status-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--monitor-success);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--monitor-success) 20%, transparent);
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
.automatic-rail__scroll {
  flex: 1;
  overflow-y: auto;
  padding: 16px;
}
.analysis-scope {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding-bottom: 12px;
  border-bottom: 1px solid var(--monitor-border);
}
.analysis-scope__title {
  overflow: hidden;
  color: var(--monitor-text);
  font-size: 13.5px;
  font-weight: 700;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.analysis-scope__time {
  color: var(--monitor-muted);
  font-size: 11px;
}
.analysis-error {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 10px;
  padding: 8px 10px;
  border-radius: 7px;
  background: var(--monitor-error-soft);
  color: var(--monitor-error);
  font-size: 11.5px;
}
.analysis-metrics {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 8px;
  margin-top: 14px;
}
.metric-card {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 10px 8px;
  border: 1px solid var(--monitor-border);
  border-radius: 8px;
  background: var(--monitor-surface);
  text-align: center;
  transition: border-color 0.15s ease;
}
.metric-label {
  color: var(--monitor-muted);
  font-size: 11px;
  font-weight: 500;
}
.metric-value {
  color: var(--monitor-text);
  font-size: 17px;
  font-weight: 700;
  line-height: 20px;
}
.metric-card[data-tone='danger'] .metric-value { color: var(--monitor-error); }
.metric-card[data-tone='success'] .metric-value { color: var(--monitor-success); }
.analysis-scan-notice {
  margin: 10px 0 0;
  padding: 7px 10px;
  border-left: 3px solid var(--monitor-warning);
  border-radius: 0 6px 6px 0;
  background: var(--monitor-warning-soft);
  color: var(--monitor-text-secondary);
  font-size: 11px;
  line-height: 16px;
}
.analysis-section {
  margin-top: 18px;
}
.section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 8px;
}
.section-head strong {
  color: var(--monitor-text);
  font-size: 12px;
  font-weight: 600;
}
.section-head small {
  color: var(--monitor-muted);
  font-size: 11px;
}
.trend-chart {
  display: flex;
  height: 76px;
  align-items: stretch;
  gap: 6px;
  padding-top: 6px;
}
.trend-day {
  display: flex;
  min-width: 0;
  flex: 1;
  flex-direction: column;
  align-items: center;
  gap: 4px;
}
.trend-bar {
  position: relative;
  width: 100%;
  flex: 1;
  border-bottom: 1px solid var(--monitor-border);
}
.trend-bar i, .trend-bar b {
  position: absolute;
  bottom: 0;
  border-radius: 3px 3px 0 0;
}
.trend-bar i {
  inset-inline: 15% 15%;
  background: color-mix(in srgb, var(--monitor-accent) 35%, var(--monitor-fill));
}
.trend-bar b {
  right: 15%;
  width: 30%;
  background: var(--monitor-error);
}
.trend-day small {
  color: var(--monitor-muted);
  font-size: 10.5px;
}
.rank-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin: 0;
  padding: 0;
  list-style: none;
}
.rank-list li {
  display: flex;
  min-width: 0;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 8px;
  border-radius: 6px;
  background: var(--monitor-surface);
  font-size: 11.5px;
}
.module-name {
  overflow: hidden;
  color: var(--monitor-text);
  text-overflow: ellipsis;
  white-space: nowrap;
}
.fail-count {
  flex: 0 0 auto;
  color: var(--monitor-error);
  font-size: 11px;
  font-weight: 600;
}
.failure-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.failure-list article {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 8px 10px;
  border: 1px solid var(--monitor-border);
  border-left: 3px solid var(--monitor-error);
  border-radius: 6px;
  background: var(--monitor-surface);
}
.failure-status {
  padding: 1px 5px;
  border-radius: 4px;
  background: var(--monitor-error-soft);
  color: var(--monitor-error);
  font-size: 10.5px;
  font-weight: 600;
  white-space: nowrap;
}
.failure-info { min-width: 0; flex: 1; }
.failure-info strong {
  display: block;
  overflow: hidden;
  color: var(--monitor-text);
  font-size: 11.5px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.failure-info small {
  display: block;
  overflow: hidden;
  margin-top: 2px;
  color: var(--monitor-muted);
  font-size: 11px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.failure-info time {
  display: block;
  margin-top: 3px;
  color: var(--monitor-muted);
  font-size: 10.5px;
}
.device-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.device-list article {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 8px;
  border-radius: 6px;
  background: var(--monitor-surface);
}
.device-dot {
  width: 6px;
  height: 6px;
  flex: 0 0 auto;
  border-radius: 50%;
  background: var(--monitor-border-strong);
}
.device-dot[data-recent='true'] {
  background: var(--monitor-success);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--monitor-success) 20%, transparent);
}
.device-info { min-width: 0; flex: 1; }
.device-info strong {
  display: block;
  overflow: hidden;
  color: var(--monitor-text);
  font-size: 11.5px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.device-info small {
  display: block;
  overflow: hidden;
  color: var(--monitor-muted);
  font-size: 10.5px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.device-status {
  flex: 0 0 auto;
  color: var(--monitor-muted);
  font-size: 11px;
}
.analysis-empty {
  margin: 0;
  padding: 8px 0;
  color: var(--monitor-muted);
  font-size: 11.5px;
}
.analysis-suggestion {
  margin-top: 20px;
  padding: 12px;
  border: 1px solid color-mix(in srgb, var(--monitor-accent) 25%, var(--monitor-border));
  border-radius: 8px;
  background: var(--monitor-user-bubble);
}
.suggestion-head {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--monitor-accent);
  font-size: 12px;
  font-weight: 700;
}
.analysis-suggestion p {
  margin: 6px 0 0;
  color: var(--monitor-text-secondary);
  font-size: 11.5px;
  line-height: 17px;
}
.analysis-policy {
  margin-top: 16px;
  border-top: 1px solid var(--monitor-border);
  padding-top: 10px;
}
.analysis-policy summary {
  color: var(--monitor-muted);
  cursor: pointer;
  font-size: 11px;
}
.analysis-policy p {
  margin: 6px 0 0;
  color: var(--monitor-muted);
  font-size: 11px;
  line-height: 15px;
}
button:focus-visible, summary:focus-visible { outline: 2px solid var(--monitor-accent); outline-offset: 2px; }
.is-loading { animation: analysis-spin .8s linear infinite; }
@keyframes analysis-spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .is-loading { animation-duration: 1.8s; } }
</style>
