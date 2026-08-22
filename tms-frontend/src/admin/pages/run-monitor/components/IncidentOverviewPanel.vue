<template>
  <section class="incident-overview-panel">
    <div class="business-summary">
      <article class="business-summary__lead">
        <span class="business-summary__icon"><ElIcon><WarningFilled /></ElIcon></span>
        <div class="business-summary__lead-copy">
          <small>{{ presentation.typeLabel }}</small>
          <h2>{{ presentation.title }}</h2>
          <p>{{ presentation.description }}</p>
        </div>
      </article>
      <div class="business-summary__guidance">
        <article class="business-summary__item is-impact">
          <span><ElIcon><Warning /></ElIcon></span>
          <div><small>{{ t('runMonitor.businessImpact') }}</small><p>{{ presentation.impact }}</p></div>
        </article>
        <article class="business-summary__item is-action">
          <span><ElIcon><Guide /></ElIcon></span>
          <div><small>{{ t('runMonitor.businessAction') }}</small><p>{{ presentation.action }}</p></div>
        </article>
      </div>
    </div>

    <dl class="incident-facts">
      <div class="is-kind">
        <dt>{{ t('runMonitor.incidentKind') }}</dt>
        <dd><strong>{{ presentation.typeLabel }}</strong></dd>
      </div>
      <div class="is-area">
        <dt>{{ t('runMonitor.businessModule') }}</dt>
        <dd><strong>{{ presentation.area }}</strong></dd>
      </div>
      <div class="is-count">
        <dt>{{ t('runMonitor.occurrenceCount') }}</dt>
        <dd><strong>{{ incident.count }}</strong></dd>
      </div>
    </dl>

    <RunMonitorDetailSection :title="t('runMonitor.occurrenceWindow')" tone="danger">
      <template #icon><Clock /></template>
      <div class="incident-window">
        <div class="incident-window__point">
          <span></span>
          <small>{{ t('runMonitor.firstSeenAt') }}</small>
          <strong>{{ formatDate(incident.firstSeenAt) }}</strong>
        </div>
        <div class="incident-window__rail" aria-hidden="true"><span></span></div>
        <div class="incident-window__point is-latest">
          <span></span>
          <small>{{ t('runMonitor.lastSeenAt') }}</small>
          <strong>{{ formatDate(incident.lastSeenAt) }}</strong>
        </div>
      </div>
    </RunMonitorDetailSection>

    <ElCollapse v-model="technicalSections" class="technical-details">
      <ElCollapseItem name="technical">
        <template #title>
          <span class="technical-details__title">
            <ElIcon><Tools /></ElIcon>
            <span>{{ t('runMonitor.technicalDetails') }}</span>
            <small>{{ t('runMonitor.technicalDetailsHint') }}</small>
          </span>
        </template>
        <dl class="technical-details__grid">
          <div><dt>{{ t('runMonitor.originalIssueType') }}</dt><dd><code>{{ incident.kind || '-' }}</code></dd></div>
          <div><dt>{{ t('runMonitor.technicalComponent') }}</dt><dd><code>{{ incident.component || '-' }}</code></dd></div>
          <div><dt>{{ t('runMonitor.reportingSource') }}</dt><dd><code>{{ incident.sourceSystem || '-' }}</code></dd></div>
          <div><dt>{{ t('runMonitor.environment') }}</dt><dd><code>{{ incident.environment || '-' }}</code></dd></div>
          <div class="is-wide"><dt>{{ t('runMonitor.originalIssueMessage') }}</dt><dd><pre>{{ incident.summary || '-' }}</pre></dd></div>
          <div v-if="incident.runRef" class="is-wide"><dt>{{ t('runMonitor.linkedRun') }}</dt><dd><code>{{ incident.runRef.runId }}</code></dd></div>
        </dl>
      </ElCollapseItem>
    </ElCollapse>
  </section>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { ElCollapse, ElCollapseItem, ElIcon } from 'element-plus'
import { Clock, Guide, Tools, Warning, WarningFilled } from '@element-plus/icons-vue'

import { buildIncidentPresentation } from '../incidentPresentation'
import type { RunObserverIncident } from '../runMonitorTypes'
import RunMonitorDetailSection from './RunMonitorDetailSection.vue'

const props = defineProps<{ incident: RunObserverIncident }>()
const { t, locale } = useI18n()
const technicalSections = ref<string[]>([])
const presentation = computed(() => buildIncidentPresentation(
  props.incident,
  (key, params) => t(key, params || {}),
))

function formatDate(value: string): string {
  const timestamp = Date.parse(value)
  if (!Number.isFinite(timestamp)) return '-'
  return new Intl.DateTimeFormat(locale.value === 'en' ? 'en-GB' : 'zh-CN', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
  }).format(timestamp)
}
</script>

<style scoped>
.incident-overview-panel { display: grid; gap: 20px; min-width: 0; }

/* ── 概要卡：渐变 hero 头 + 并排引导卡 ── */
.business-summary {
  overflow: hidden;
  border: 1px solid var(--color-border);
  border-radius: 16px;
  background: var(--color-surface);
  box-shadow: var(--shadow-sm);
}

.business-summary article { min-width: 0; }

.business-summary__lead {
  display: grid;
  grid-template-columns: 56px minmax(0, 1fr);
  align-items: center;
  gap: 18px;
  padding: 24px 28px;
  background: linear-gradient(135deg, var(--color-danger-soft) 0%, var(--color-surface) 68%);
}

.business-summary__icon {
  display: grid;
  width: 56px;
  height: 56px;
  place-items: center;
  border-radius: 16px;
  background: var(--color-danger);
  color: #fff;
  box-shadow: 0 10px 22px rgba(220, 38, 38, 0.22);
  font-size: 26px;
}

.business-summary__lead-copy { min-width: 0; }
.business-summary small { display: block; color: var(--color-muted); font-size: 11px; font-weight: 700; letter-spacing: .05em; }
.business-summary__lead small { color: var(--color-danger); }
.business-summary h2 { margin: 6px 0 0; color: var(--color-text); font-size: 20px; font-weight: 760; line-height: 1.3; letter-spacing: -.01em; }
.business-summary p { margin: 8px 0 0; color: var(--color-muted); font-size: 13px; line-height: 1.65; }

.business-summary__guidance {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 14px;
  padding: 16px 20px 20px;
}

.business-summary__item {
  display: grid;
  grid-template-columns: 40px minmax(0, 1fr);
  align-items: start;
  gap: 13px;
  padding: 15px 16px;
  border-radius: 12px;
}

.business-summary__item > span {
  display: grid;
  width: 40px;
  height: 40px;
  place-items: center;
  border-radius: 11px;
  font-size: 18px;
  color: #fff;
}

.business-summary__item small { font-weight: 750; }
.business-summary__item p { margin-top: 5px; font-size: 12.5px; line-height: 1.6; }
.business-summary__item.is-impact { background: var(--color-warning-soft); }
.business-summary__item.is-impact > span { background: var(--color-warning); }
.business-summary__item.is-action { background: var(--color-primary-soft); }
.business-summary__item.is-action > span { background: var(--color-primary); }

/* ── 统计卡 ── */
.incident-facts {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 14px;
  margin: 0;
}

.incident-facts > div {
  min-width: 0;
  padding: 18px 20px;
  border: 1px solid var(--color-border);
  border-radius: 14px;
  background: var(--color-surface);
  box-shadow: var(--shadow-sm);
  transition: transform .16s ease, box-shadow .16s ease;
}

.incident-facts > div:hover { transform: translateY(-2px); box-shadow: var(--shadow-md); }
.incident-facts dt { color: var(--color-muted); font-size: 11px; font-weight: 650; }
.incident-facts dd { min-width: 0; margin: 8px 0 0; }
.incident-facts strong { display: block; overflow: hidden; color: var(--color-text); font-size: 13.5px; font-weight: 750; text-overflow: ellipsis; white-space: nowrap; }
.incident-facts .is-count strong { font-size: 28px; line-height: 1; color: var(--color-primary); font-variant-numeric: tabular-nums; }

/* ── 发生时间窗口 ── */
.incident-window { display: grid; grid-template-columns: minmax(160px, auto) minmax(70px, 1fr) minmax(160px, auto); align-items: center; gap: 16px; }
.incident-window__point { display: grid; grid-template-columns: 12px minmax(0, 1fr); gap: 4px 10px; min-width: 0; }
.incident-window__point > span { grid-row: 1 / span 2; align-self: center; width: 10px; height: 10px; border: 2px solid var(--color-surface); border-radius: 50%; background: var(--color-muted); box-shadow: 0 0 0 3px var(--color-surface-muted); }
.incident-window__point.is-latest > span { background: var(--color-danger); box-shadow: 0 0 0 3px var(--color-danger-soft); }
.incident-window__point small { color: var(--color-muted); font-size: 11px; }
.incident-window__point strong { color: var(--color-text); font-size: 12.5px; }
.incident-window__rail { height: 2px; border-radius: 2px; background: linear-gradient(90deg, var(--color-danger) 0%, color-mix(in srgb, var(--color-danger) 25%, var(--color-border)) 100%); }

/* ── 技术细节折叠 ── */
.technical-details { overflow: hidden; border: 1px solid var(--color-border); border-radius: 14px; background: var(--color-surface); }
.technical-details :deep(.el-collapse-item__header) { min-height: 46px; padding: 0 18px; border-bottom-color: var(--color-border); background: transparent; font-size: 12px; }
.technical-details :deep(.el-collapse-item__wrap) { border-bottom: 0; background: transparent; }
.technical-details__title { display: inline-flex; min-width: 0; align-items: center; gap: 8px; color: var(--color-text); font-size: 12px; font-weight: 650; }
.technical-details__title small { color: var(--color-muted); font-size: 10px; font-weight: 400; }
.technical-details__grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; margin: 0; padding: 4px 18px 18px; }
.technical-details__grid > div { min-width: 0; padding: 10px 12px; border: 1px solid var(--color-border); border-radius: 8px; background: var(--color-surface-muted); }
.technical-details__grid .is-wide { grid-column: 1 / -1; }
.technical-details__grid dt { color: var(--color-muted); font-size: 10px; }
.technical-details__grid dd { min-width: 0; margin: 5px 0 0; }
.technical-details__grid code, .technical-details__grid pre { display: block; overflow: auto; margin: 0; color: var(--color-text); font: 10.5px/1.55 "Cascadia Code", Consolas, monospace; white-space: pre-wrap; overflow-wrap: anywhere; }

@media (max-width: 960px) {
  .incident-window { grid-template-columns: 1fr; align-items: start; }
  .incident-window__rail { width: 2px; height: 20px; margin-left: 5px; }
}

@media (max-width: 640px) {
  .business-summary__lead { grid-template-columns: 44px minmax(0, 1fr); gap: 14px; padding: 18px; }
  .business-summary__icon { width: 44px; height: 44px; border-radius: 13px; font-size: 21px; }
  .business-summary h2 { font-size: 17px; }
  .business-summary__guidance { grid-template-columns: 1fr; }
  .incident-facts { grid-template-columns: 1fr; }
  .incident-facts .is-count strong { font-size: 24px; }
  .technical-details__title small { display: none; }
  .technical-details__grid { grid-template-columns: 1fr; }
  .technical-details__grid .is-wide { grid-column: auto; }
}
</style>
