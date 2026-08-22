<template>
  <section class="agent-flow" aria-label="AI 分析与工具调用过程">
    <details class="flow-disclosure flow-disclosure--reasoning" :data-state="state">
      <summary class="flow-row">
        <span class="flow-row__leading"><ElIcon><MagicStick /></ElIcon></span>
        <strong>思考推断</strong>
        <i aria-hidden="true" />
        <span class="flow-row__summary">{{ summary }}</span>
        <span class="sr-only">{{ stateLabel(state) }}</span>
      </summary>
      <div class="reasoning-body">
        <div class="reasoning-note">
          <ElIcon><CircleCheck /></ElIcon>
          <span>仅展示可审计的分析进度与推断轨迹，不展示模型内部隐性推理。</span>
        </div>
        <ol v-if="details.length" class="reasoning-steps">
          <li v-for="item in details" :key="item">{{ item }}</li>
        </ol>
      </div>
    </details>

    <details
      v-for="row in tools"
      :key="row.id"
      class="flow-disclosure flow-disclosure--tool"
      :data-state="row.state"
    >
      <summary class="flow-row">
        <span class="flow-row__leading">
          <ElIcon><component :is="toolIcon(row)" /></ElIcon>
        </span>
        <strong>{{ row.title }}</strong>
        <i aria-hidden="true" />
        <span class="flow-row__summary" :data-error="row.state === 'error' || undefined">
          {{ row.summary }}
        </span>
        <time>{{ row.occurredAt }}</time>
        <span class="sr-only">{{ stateLabel(row.state) }}</span>
      </summary>
      <div class="io-card">
        <section v-if="row.input" class="io-card__section">
          <div class="io-badge io-badge--in">INPUT</div>
          <pre><code>{{ row.input }}</code></pre>
        </section>
        <section v-if="row.output" class="io-card__section" :data-error="row.state === 'error' || undefined">
          <div class="io-badge io-badge--out">OUTPUT</div>
          <pre><code>{{ row.output }}</code></pre>
        </section>
      </div>
    </details>
  </section>
</template>

<script setup lang="ts">
import {
  CircleCheck,
  CircleClose,
  Connection,
  Document,
  EditPen,
  MagicStick,
  Search,
  Tools,
  Warning,
} from '@element-plus/icons-vue'
import { ElIcon } from 'element-plus'

import type { MonitorToolRow, MonitorToolState } from '../runMonitorWorkbenchModel'

defineProps<{
  state: MonitorToolState
  summary: string
  details: string[]
  tools: MonitorToolRow[]
  toolchainLegacyClass?: string
}>()

function toolIcon(row: MonitorToolRow) {
  if (row.state === 'error') return CircleClose
  if (row.state === 'stopped') return Warning
  if (row.tool === 'local_helper.search_evidence' || row.tool === 'source.search') return Search
  if (row.tool === 'source.read' || row.tool === 'run.events' || row.tool === 'run.diagnostics') return Document
  if (row.tool === 'source.symbols') return Connection
  if (row.tool === 'source.modify') return EditPen
  if (row.tool === 'source.verify' || row.tool === 'run.analysis') return CircleCheck
  return Tools
}

function stateLabel(state: MonitorToolState): string {
  if (state === 'running') return '正在运行'
  if (state === 'error') return '执行失败'
  if (state === 'stopped') return '已停止'
  return '已完成'
}
</script>

<style scoped>
.agent-flow {
  display: grid;
  min-width: 0;
  gap: 4px;
}

.flow-disclosure {
  min-width: 0;
  border-radius: 8px;
  transition: background 0.18s ease;
}

.flow-row {
  position: relative;
  display: grid;
  min-width: 0;
  min-height: 32px;
  grid-template-columns: 20px auto 2px minmax(0, 1fr) auto;
  align-items: center;
  gap: 8px;
  overflow: hidden;
  padding: 4px 8px;
  border-radius: 8px;
  color: var(--monitor-muted);
  cursor: pointer;
  list-style: none;
  transition: all 0.18s ease;
}

.flow-row::-webkit-details-marker { display: none; }

.flow-row:hover,
.flow-row:focus-visible {
  outline: 0;
  background: var(--monitor-fill);
}

.flow-row__leading {
  display: grid;
  width: 18px;
  height: 18px;
  place-items: center;
  flex: none;
  color: var(--monitor-accent);
  font-size: 14px;
}

.flow-row strong {
  color: var(--monitor-text);
  font-size: 12px;
  font-weight: 700;
  line-height: 20px;
  white-space: nowrap;
}

.flow-row > i {
  width: 3px;
  height: 3px;
  border-radius: 50%;
  background: var(--monitor-border-strong);
}

.flow-row__summary {
  min-width: 0;
  overflow: hidden;
  color: var(--monitor-text-secondary);
  font-size: 12px;
  line-height: 20px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.flow-row__summary[data-error='true'] { color: var(--monitor-error); }

.flow-row time {
  color: var(--monitor-muted);
  font-size: 10px;
  white-space: nowrap;
}

.flow-disclosure[data-state='running'] > .flow-row::after {
  position: absolute;
  inset-block: 0;
  left: -300px;
  width: 300px;
  background: linear-gradient(90deg, transparent 0%, color-mix(in srgb, var(--monitor-accent) 15%, transparent) 50%, transparent 100%);
  animation: flow-sweep 2.4s ease-out infinite;
  content: '';
  pointer-events: none;
}

.flow-disclosure[data-state='error'] .flow-row__leading { color: var(--monitor-error); }
.flow-disclosure[data-state='stopped'] .flow-row__leading { color: var(--monitor-warning); }

.reasoning-body {
  padding: 6px 10px 10px 34px;
  color: var(--monitor-text-secondary);
  font-size: 12px;
  line-height: 20px;
}

.reasoning-note {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--monitor-muted);
  font-size: 11px;
}

.reasoning-note .el-icon {
  color: var(--monitor-success);
  font-size: 13px;
}

.reasoning-steps {
  display: grid;
  gap: 4px;
  margin: 6px 0 0;
  padding-left: 18px;
  color: var(--monitor-text-secondary);
}

.io-card {
  display: grid;
  max-height: 280px;
  margin: 6px 0 8px 34px;
  overflow: auto;
  border: 1px solid var(--monitor-border);
  border-radius: 10px;
  background: var(--monitor-fill);
}

.io-card__section {
  display: grid;
  max-height: 160px;
  grid-template-columns: 52px minmax(0, 1fr);
  gap: 8px;
  overflow: auto;
  padding: 8px 12px;
}

.io-card__section + .io-card__section {
  border-top: 1px solid var(--monitor-border);
}

.io-badge {
  display: inline-block;
  align-self: start;
  padding: 1px 4px;
  border-radius: 4px;
  font-family: Consolas, 'SFMono-Regular', monospace;
  font-size: 9px;
  font-weight: 700;
  line-height: 14px;
  text-align: center;
}

.io-badge--in {
  background: #eff6ff;
  color: #2563eb;
}

.io-badge--out {
  background: #f0fdf4;
  color: #16a34a;
}

.io-card__section[data-error='true'] .io-badge--out {
  background: var(--monitor-error-soft);
  color: var(--monitor-error);
}

.io-card__section pre {
  min-width: 0;
  margin: 0;
  color: var(--monitor-text-secondary);
  font-family: Consolas, 'SFMono-Regular', monospace;
  font-size: 11px;
  line-height: 17px;
  white-space: pre-wrap;
  word-break: break-word;
}

.io-card__section[data-error='true'] pre {
  color: var(--monitor-error);
}

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
}

@keyframes flow-sweep { 0% { left: -300px; } 90%, 100% { left: 100%; } }
@media (prefers-reduced-motion: reduce) {
  .flow-disclosure[data-state='running'] > .flow-row::after { animation: none; }
}
</style>
