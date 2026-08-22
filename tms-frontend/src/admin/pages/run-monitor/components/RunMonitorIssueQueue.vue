<template>
  <aside class="issue-queue" aria-label="问题队列">
    <header class="issue-queue__header">
      <div class="issue-queue__title-wrap">
        <strong>{{ lane === 'business' ? '业务问题' : '源码问题' }}</strong>
        <span v-if="total > 0" class="issue-queue__count">{{ total }}</span>
      </div>
      <button
        type="button"
        class="issue-queue__refresh-btn"
        :aria-label="loading ? '正在刷新' : '刷新问题队列'"
        :disabled="loading"
        @click="emit('refresh')"
      >
        <ElIcon :class="{ 'is-loading': loading }"><Refresh /></ElIcon>
      </button>
    </header>

    <div v-if="errorMessage" class="issue-queue__error" role="alert">
      <ElIcon><Warning /></ElIcon>
      <div class="issue-queue__error-copy">
        <strong>读取服务异常</strong>
        <span>{{ errorMessage }}</span>
      </div>
    </div>

    <div v-if="loading && !items.length" class="issue-queue__skeleton" aria-label="正在读取问题">
      <span v-for="index in 5" :key="index" />
    </div>
    <div v-else-if="items.length" class="issue-queue__list">
      <button
        v-for="item in items"
        :key="item.key"
        type="button"
        class="issue-row"
        :class="{ 'is-active': item.key === selectedKey }"
        :aria-current="item.key === selectedKey ? 'true' : undefined"
        :aria-label="`${item.module}，${item.title}`"
        @click="emit('select', item.key)"
      >
        <span class="issue-row__state-dot" :data-state="item.state" aria-hidden="true" />
        <div class="issue-row__body">
          <div class="issue-row__main-line">
            <strong :title="item.module">{{ item.module }}</strong>
            <time :title="item.occurredAt">{{ item.occurredAt }}</time>
          </div>
          <div class="issue-row__sub-line">
            <span class="issue-row__state-tag" :data-state="item.state">
              {{ formatStateText(item) }}
            </span>
          </div>
        </div>
      </button>
    </div>
    <div v-else class="issue-queue__empty">
      <div class="issue-queue__empty-icon">
        <ElIcon><CircleCheck /></ElIcon>
      </div>
      <strong>当前没有待处理问题</strong>
      <small>AI 智能监控服务正在持续运行中</small>
    </div>

    <footer v-if="total > pageSize" class="issue-queue__footer">
      <ElPagination
        small
        background
        :current-page="page"
        :page-size="pageSize"
        :pager-count="5"
        :total="total"
        layout="prev, pager, next"
        @current-change="emit('page-change', $event)"
      />
    </footer>
  </aside>
</template>

<script setup lang="ts">
import { CircleCheck, Refresh, Warning } from '@element-plus/icons-vue'
import { ElIcon, ElPagination } from 'element-plus'

import type { MonitorItemState, MonitorLane, MonitorQueueItem } from '../runMonitorWorkbenchModel'

defineProps<{
  lane: MonitorLane
  items: MonitorQueueItem[]
  selectedKey: string
  loading: boolean
  errorMessage: string
  total: number
  page: number
  pageSize: number
}>()

const emit = defineEmits<{
  select: [key: string]
  refresh: []
  'page-change': [page: number]
}>()

function formatStateText(item: MonitorQueueItem): string {
  if (item.stateLabel) return item.stateLabel
  switch (item.state) {
    case 'waiting': return '待研判'
    case 'running': return '分析中'
    case 'review': return '待核查'
    case 'done': return '已完成'
    case 'error': return '异常'
    default: return '待处理'
  }
}
</script>

<style scoped>
.issue-queue {
  display: flex;
  min-width: 0;
  min-height: 0;
  flex-direction: column;
  border-right: 1px solid var(--monitor-border);
  background: var(--monitor-sidebar);
}

.issue-queue__header {
  display: flex;
  min-height: 54px;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 14px;
  border-bottom: 1px solid var(--monitor-border);
  background: var(--monitor-surface);
}

.issue-queue__title-wrap {
  display: flex;
  align-items: center;
  gap: 8px;
}

.issue-queue__title-wrap strong {
  color: var(--monitor-text);
  font-size: 14px;
  font-weight: 750;
  line-height: 20px;
}

.issue-queue__count {
  display: inline-block;
  padding: 1px 7px;
  border-radius: 999px;
  background: var(--monitor-fill);
  color: var(--monitor-text-secondary);
  font-size: 11px;
  font-weight: 700;
  line-height: 16px;
  font-variant-numeric: tabular-nums;
}

.issue-queue__refresh-btn {
  display: grid;
  width: 28px;
  height: 28px;
  place-items: center;
  border: 1px solid var(--monitor-border);
  border-radius: 7px;
  background: transparent;
  color: var(--monitor-muted);
  cursor: pointer;
  transition: all 0.18s ease;
}

.issue-queue__refresh-btn:hover,
.issue-queue__refresh-btn:focus-visible {
  border-color: var(--monitor-border-strong);
  background: var(--monitor-fill);
  color: var(--monitor-accent);
  outline: none;
}

.issue-queue__error {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  margin: 10px 10px 4px;
  padding: 9px 11px;
  border: 1px solid color-mix(in srgb, var(--monitor-error) 24%, var(--monitor-border));
  border-radius: 8px;
  background: var(--monitor-error-soft);
  color: var(--monitor-error);
  font-size: 11px;
  line-height: 16px;
}

.issue-queue__error .el-icon {
  margin-top: 1px;
  font-size: 14px;
  flex: 0 0 auto;
}

.issue-queue__error-copy {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.issue-queue__error-copy strong {
  font-weight: 700;
}

.issue-queue__list {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 8px;
  scrollbar-width: thin;
}

.issue-row {
  position: relative;
  display: grid;
  width: 100%;
  grid-template-columns: 8px minmax(0, 1fr);
  align-items: center;
  gap: 10px;
  margin: 0 0 6px;
  padding: 9px 10px 9px 12px;
  border: 1px solid var(--monitor-border);
  border-radius: 9px;
  background: var(--monitor-surface);
  color: inherit;
  cursor: pointer;
  font-family: inherit;
  text-align: left;
  transition: all 0.18s ease;
}

.issue-row::before {
  content: '';
  position: absolute;
  top: 8px;
  bottom: 8px;
  left: 0;
  width: 3px;
  border-radius: 0 4px 4px 0;
  background: var(--monitor-accent);
  opacity: 0;
  transform: scaleY(0.3);
  transition: all 0.18s ease;
}

.issue-row:hover {
  border-color: var(--monitor-border-strong);
  background: var(--monitor-fill);
  transform: translateY(-1px);
}

.issue-row:focus-visible {
  border-color: var(--monitor-accent);
  outline: none;
}

.issue-row.is-active {
  border-color: var(--monitor-accent);
  background: color-mix(in srgb, var(--monitor-accent) 6%, var(--monitor-surface));
  box-shadow: 0 2px 8px rgba(65, 118, 230, 0.08);
}

.issue-row.is-active::before {
  opacity: 1;
  transform: scaleY(1);
}

.issue-row__state-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--monitor-muted);
}

.issue-row__state-dot[data-state='waiting'] { background: var(--monitor-warning); box-shadow: 0 0 0 2px rgba(214, 138, 22, 0.18); }
.issue-row__state-dot[data-state='running'] { background: var(--monitor-accent); box-shadow: 0 0 0 2px rgba(65, 118, 230, 0.18); }
.issue-row__state-dot[data-state='review'] { background: var(--monitor-source); box-shadow: 0 0 0 2px rgba(65, 118, 230, 0.18); }
.issue-row__state-dot[data-state='done'] { background: var(--monitor-success); box-shadow: 0 0 0 2px rgba(21, 145, 95, 0.18); }
.issue-row__state-dot[data-state='error'] { background: var(--monitor-error); box-shadow: 0 0 0 2px rgba(217, 45, 32, 0.18); }

.issue-row__body {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 3px;
}

.issue-row__main-line {
  display: flex;
  min-width: 0;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.issue-row__main-line strong {
  overflow: hidden;
  color: var(--monitor-text);
  font-size: 13px;
  font-weight: 700;
  line-height: 18px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.issue-row.is-active .issue-row__main-line strong {
  color: var(--monitor-accent);
}

.issue-row__main-line time {
  flex: 0 0 auto;
  color: var(--monitor-muted);
  font-size: 10px;
  line-height: 16px;
}

.issue-row__sub-line {
  display: flex;
  align-items: center;
}

.issue-row__state-tag {
  display: inline-block;
  padding: 0 5px;
  border-radius: 4px;
  font-size: 10px;
  font-weight: 600;
  line-height: 16px;
}

.issue-row__state-tag[data-state='waiting'] { background: var(--monitor-warning-soft); color: var(--monitor-warning); }
.issue-row__state-tag[data-state='running'] { background: #eff6ff; color: var(--monitor-accent); }
.issue-row__state-tag[data-state='review'] { background: #eff6ff; color: var(--monitor-source); }
.issue-row__state-tag[data-state='done'] { background: var(--monitor-success-soft); color: var(--monitor-success); }
.issue-row__state-tag[data-state='error'] { background: var(--monitor-error-soft); color: var(--monitor-error); }

.issue-queue__skeleton {
  display: grid;
  gap: 8px;
  padding: 12px;
}

.issue-queue__skeleton span {
  height: 48px;
  border-radius: 8px;
  background: var(--monitor-fill);
  animation: queue-pulse 1.6s ease-in-out infinite;
}

.issue-queue__empty {
  display: flex;
  flex: 1;
  min-height: 260px;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 28px 16px;
  color: var(--monitor-muted);
  text-align: center;
}

.issue-queue__empty-icon {
  width: 44px;
  height: 44px;
  display: grid;
  place-items: center;
  border-radius: 12px;
  background: var(--monitor-success-soft);
  color: var(--monitor-success);
  font-size: 22px;
  box-shadow: 0 2px 8px rgba(21, 145, 95, 0.12);
}

.issue-queue__empty strong {
  margin-top: 12px;
  color: var(--monitor-text);
  font-size: 13px;
  font-weight: 700;
}

.issue-queue__empty small {
  margin-top: 4px;
  color: var(--monitor-muted);
  font-size: 11px;
}

.issue-queue__footer {
  display: flex;
  justify-content: center;
  padding: 8px;
  border-top: 1px solid var(--monitor-border);
  background: var(--monitor-surface);
}

@keyframes queue-pulse { 50% { opacity: .55; } }
@media (prefers-reduced-motion: reduce) { .issue-queue__skeleton span { animation: none; } }
</style>
