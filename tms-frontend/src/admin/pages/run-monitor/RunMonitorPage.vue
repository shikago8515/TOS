<template>
  <div class="monitor-workbench">
    <header class="monitor-workbench__topbar">
      <div class="monitor-workbench__brand">
        <button type="button" class="back-btn" aria-label="返回管理端" @click="backToAdmin">
          <ElIcon><ArrowLeft /></ElIcon>
        </button>
        <span class="brand-badge"><ElIcon><Monitor /></ElIcon></span>
        <div class="brand-text">
          <strong>AI 智能监控</strong>
          <small>全链路异常感知与智能协同研判中心</small>
        </div>
      </div>
      <nav class="monitor-mode-switch" aria-label="AI 智能监控模式">
        <button
          type="button"
          :class="{ 'is-active': monitorMode === 'issues' }"
          :aria-current="monitorMode === 'issues' ? 'page' : undefined"
          @click="selectMonitorMode('issues')"
        >问题中心</button>
        <button
          type="button"
          :class="{ 'is-active': monitorMode === 'users' }"
          :aria-current="monitorMode === 'users' ? 'page' : undefined"
          @click="selectMonitorMode('users')"
        >用户监控</button>
      </nav>
      <div class="monitor-workbench__actions">
        <span class="connection-state" :data-state="workbench.connectionState.value">
          <i aria-hidden="true" />
          {{ connectionLabel }}
        </span>
        <button
          type="button"
          class="action-btn"
          :disabled="activeLoading"
          aria-label="刷新当前问题"
          @click="refreshCurrent"
        >
          <ElIcon :class="{ 'is-loading': activeLoading }"><Refresh /></ElIcon>
          <span>刷新</span>
        </button>
      </div>
    </header>

    <main v-if="monitorMode === 'issues'" class="monitor-workbench__body">
      <RunMonitorIssueQueue
        :lane="workbench.activeLane.value"
        :items="queueItems"
        :selected-key="selectedKey"
        :loading="activeLoading"
        :error-message="activeError"
        :total="activeTotal"
        :page="activePage"
        :page-size="activePageSize"
        @select="selectIssue"
        @refresh="workbench.refreshAll"
        @page-change="changePage"
      />

      <RunMonitorAnalysisCanvas
        :lane="workbench.activeLane.value"
        :business-run="workbench.business.selectedRun.value"
        :business-detail="workbench.business.selectedDetail.value"
        :source-job="workbench.analysis.selectedJob.value"
        :source-detail="workbench.analysis.detail.value"
        :loading="activeDetailLoading"
        :error-message="activeDetailError"
        :action-loading="activeActionLoading"
        :can-request-evidence="canRequestEvidence"
        @update-business="workbench.business.updateStatus"
        @review-source="workbench.analysis.review"
        @retry-source="workbench.analysis.retry"
      />

      <RunMonitorDecisionRail
        :active-lane="workbench.activeLane.value"
        :business-count="workbench.business.total.value"
        :source-count="workbench.analysis.total.value"
        @select="workbench.selectLane"
      />
    </main>
    <UserMonitorWorkbench
      v-else
      ref="userMonitorRef"
      :can-request-evidence="canRequestEvidence"
    />
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ArrowLeft, Monitor, Refresh } from '@element-plus/icons-vue'
import { ElIcon } from 'element-plus'

import { useAuthStore } from '../../../app/stores/authStore'
import { tosPermissions } from '../../../domain/accessControl'
import RunMonitorAnalysisCanvas from './components/RunMonitorAnalysisCanvas.vue'
import RunMonitorDecisionRail from './components/RunMonitorDecisionRail.vue'
import RunMonitorIssueQueue from './components/RunMonitorIssueQueue.vue'
import UserMonitorWorkbench from './components/UserMonitorWorkbench.vue'
import { useRunMonitorWorkbench } from './composables/useRunMonitorWorkbench'
import { projectBusinessQueueItem, projectSourceQueueItem } from './runMonitorWorkbenchModel'

defineOptions({ name: 'AdminRunMonitorPage' })
const router = useRouter()
const route = useRoute()
const authStore = useAuthStore()
const workbench = useRunMonitorWorkbench()
const userMonitorRef = ref<InstanceType<typeof UserMonitorWorkbench> | null>(null)
const monitorMode = computed<'issues' | 'users'>(() => route.query.mode === 'users' ? 'users' : 'issues')
const canRequestEvidence = computed(() => authStore.hasPermission(tosPermissions.runMonitorEvidenceRead))
const isSource = computed(() => workbench.activeLane.value === 'source')
const queueItems = computed(() => isSource.value
  ? workbench.analysis.items.value.map(projectSourceQueueItem)
  : workbench.business.items.value.map(projectBusinessQueueItem))
const selectedKey = computed(() => isSource.value
  ? workbench.analysis.selectedJob.value?.jobId || ''
  : workbench.business.selectedRun.value?.canonicalRunKey || workbench.business.selectedRun.value?.runId || '')
const activeLoading = computed(() => monitorMode.value === 'users'
  ? false
  : isSource.value ? workbench.analysis.loading.value : workbench.business.loading.value)
const activeError = computed(() => isSource.value ? workbench.analysis.error.value : workbench.business.error.value)
const activeTotal = computed(() => isSource.value ? workbench.analysis.total.value : workbench.business.total.value)
const activePage = computed(() => isSource.value ? workbench.analysis.page.value : workbench.business.page.value)
const activePageSize = computed(() => isSource.value ? workbench.analysis.pageSize.value : workbench.business.pageSize.value)
const activeDetailLoading = computed(() => isSource.value ? workbench.analysis.loading.value : workbench.business.detailLoading.value)
const activeDetailError = computed(() => isSource.value ? workbench.analysis.error.value : workbench.business.detailError.value)
const activeActionLoading = computed(() => isSource.value ? workbench.analysis.actionLoading.value : workbench.business.actionLoading.value)
const connectionLabel = computed(() => ({
  connected: '实时连接',
  connecting: '正在连接',
  fallback: '定时刷新',
  unavailable: '暂时离线',
}[workbench.connectionState.value]))

function selectIssue(key: string): void {
  if (isSource.value) {
    const job = workbench.analysis.items.value.find((item) => item.jobId === key)
    if (job) void workbench.analysis.open(job)
    return
  }
  const run = workbench.business.items.value.find((item) => (item.canonicalRunKey || item.runId) === key)
  if (run) void workbench.business.open(run)
}
function changePage(page: number): void {
  if (isSource.value) workbench.analysis.changePage(page)
  else workbench.business.changePage(page)
}
async function selectMonitorMode(mode: 'issues' | 'users'): Promise<void> {
  const query = { ...route.query }
  for (const key of ['mode', 'userId', 'conversationId', 'workspace', 'device', 'workspaceId', 'deviceId', 'dateFrom', 'dateTo']) delete query[key]
  if (mode === 'users') query.mode = 'users'
  await router.replace({ query })
}
function refreshCurrent(): void {
  if (monitorMode.value === 'users') void userMonitorRef.value?.refreshAll()
  else workbench.refreshAll()
}
function backToAdmin(): void { void router.push({ name: 'admin-console' }) }
</script>

<style scoped>
.monitor-workbench {
  --monitor-bg: #f8fafc;
  --monitor-sidebar: #ffffff;
  --monitor-surface: #ffffff;
  --monitor-fill: #f1f5f9;
  --monitor-text: #0f172a;
  --monitor-text-secondary: #475569;
  --monitor-muted: #64748b;
  --monitor-border: #e2e8f0;
  --monitor-border-strong: #cbd5e1;
  --monitor-accent: #2563eb;
  --monitor-business: #d97706;
  --monitor-source: #0d9488;
  --monitor-success: #16a34a;
  --monitor-warning: #d97706;
  --monitor-error: #dc2626;
  --monitor-success-soft: #f0fdf4;
  --monitor-warning-soft: #fffbeb;
  --monitor-error-soft: #fef2f2;
  --monitor-user-bubble: #eff6ff;
  --monitor-composer-shadow: 0 4px 20px rgba(15, 23, 42, 0.08);
  position: fixed; z-index: 1200; inset: 0; display: grid; grid-template-rows: 56px minmax(0, 1fr); overflow: hidden; background: var(--monitor-bg); color: var(--monitor-text); font-family: Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', sans-serif;
}
.monitor-workbench__topbar { display: flex; align-items: center; justify-content: space-between; gap: 16px; padding: 0 16px; border-bottom: 1px solid var(--monitor-border); background: var(--monitor-surface); box-shadow: 0 1px 2px rgba(15, 23, 42, 0.04); }
.monitor-workbench__brand, .monitor-workbench__actions { display: flex; align-items: center; gap: 10px; }
.back-btn, .action-btn { display: inline-flex; min-height: 32px; align-items: center; justify-content: center; gap: 6px; border: 1px solid var(--monitor-border); border-radius: 8px; background: var(--monitor-surface); color: var(--monitor-text-secondary); cursor: pointer; font-family: inherit; font-size: 12px; font-weight: 600; transition: all 0.18s ease; }
.back-btn { width: 32px; } .action-btn { padding: 0 12px; }
.back-btn:hover, .action-btn:hover { border-color: var(--monitor-accent); background: var(--monitor-fill); color: var(--monitor-accent); transform: translateY(-1px); }
.brand-badge { display: grid; width: 34px; height: 34px; place-items: center; border: 1px solid color-mix(in srgb, var(--monitor-accent) 34%, var(--monitor-border)); border-radius: 9px; background: var(--monitor-user-bubble); color: var(--monitor-accent); font-size: 16px; }
.brand-text { display: flex; flex-direction: column; gap: 1px; }
.brand-text strong { color: var(--monitor-text); font-size: 15px; font-weight: 800; line-height: 18px; letter-spacing: -0.01em; }
.brand-text small { color: var(--monitor-muted); font-size: 11px; line-height: 14px; }
.action-btn:disabled { cursor: wait; opacity: .55; }
.connection-state { display: inline-flex; min-height: 28px; align-items: center; gap: 6px; padding: 0 10px; border: 1px solid var(--monitor-border); border-radius: 999px; background: var(--monitor-fill); color: var(--monitor-text-secondary); font-size: 11px; font-weight: 600; }
.connection-state i { width: 6px; height: 6px; border-radius: 50%; background: var(--monitor-warning); }
.connection-state[data-state='connected'] i { background: var(--monitor-success); box-shadow: 0 0 0 2px rgba(22, 163, 74, 0.2); }
.connection-state[data-state='unavailable'] i { background: var(--monitor-error); }
.monitor-mode-switch { position: absolute; left: 50%; display: inline-flex; align-items: center; gap: 2px; padding: 3px; border: 1px solid var(--monitor-border); border-radius: 8px; background: var(--monitor-fill); transform: translateX(-50%); }
.monitor-mode-switch button { min-height: 27px; padding: 0 13px; border: 0; border-radius: 6px; background: transparent; color: var(--monitor-muted); cursor: pointer; font: inherit; font-size: 11px; font-weight: 650; }
.monitor-mode-switch button:hover { color: var(--monitor-text); }
.monitor-mode-switch button.is-active { background: var(--monitor-surface); color: var(--monitor-accent); box-shadow: 0 1px 2px rgba(15, 23, 42, .08); }
.monitor-mode-switch button:focus-visible, .back-btn:focus-visible, .action-btn:focus-visible { outline: 2px solid var(--monitor-accent); outline-offset: 2px; }
.monitor-workbench__body { display: grid; min-width: 0; min-height: 0; grid-template-columns: 280px minmax(640px, 1fr) 208px; }
:global(html.dark) .monitor-workbench {
  --monitor-bg: #0d1117; --monitor-sidebar: #161b22; --monitor-surface: #161b22; --monitor-fill: #21262d; --monitor-text: #f0f6fc; --monitor-text-secondary: #c9d1d9; --monitor-muted: #8b949e; --monitor-border: #30363d; --monitor-border-strong: #484f58; --monitor-accent: #58a6ff; --monitor-business: #f0883e; --monitor-source: #2dd4bf; --monitor-success: #3fb950; --monitor-warning: #d29922; --monitor-error: #f85149; --monitor-success-soft: rgba(46, 160, 67, 0.15); --monitor-warning-soft: rgba(187, 128, 9, 0.15); --monitor-error-soft: rgba(248, 81, 73, 0.15); --monitor-user-bubble: #1f2a3c; --monitor-composer-shadow: 0 8px 24px rgba(0, 0, 0, 0.4);
}
@media (max-width: 1180px) { .monitor-workbench__body { grid-template-columns: 248px minmax(520px, 1fr) 196px; } }
@media (max-width: 900px) {
  .monitor-workbench { position: fixed; }
  .monitor-workbench__body { grid-template-columns: 1fr; grid-template-rows: auto 260px minmax(520px, 1fr); overflow-y: auto; }
  .monitor-workbench__body :deep(.decision-rail) { grid-row: 1; border-bottom: 1px solid var(--monitor-border); border-left: 0; }
  .monitor-workbench__body :deep(.decision-rail nav) { grid-template-columns: 1fr 1fr; }
  .monitor-workbench__body :deep(.issue-queue) { grid-row: 2; border-right: 0; border-bottom: 1px solid var(--monitor-border); }
  .monitor-workbench__body :deep(.analysis-canvas) { grid-row: 3; min-height: 520px; }
}
@media (max-width: 560px) {
  .brand-text, .action-btn span, .connection-state { display: none; }
  .monitor-mode-switch { position: static; transform: none; }
  .monitor-mode-switch button { padding: 0 8px; }
  .monitor-workbench__body :deep(.decision-rail nav) { grid-template-columns: 1fr; }
}
</style>
