<template>
  <div v-if="incident" class="incident-detail-header">
    <span
      class="incident-detail-header__signal"
      :class="`is-${incident.severity}`"
      aria-hidden="true"
    >
      <ElIcon><WarningFilled /></ElIcon>
    </span>

    <div class="incident-detail-header__content">
      <h1 :title="presentation.title">
        {{ presentation.title }}
      </h1>
      <div class="incident-detail-header__meta">
        <span class="is-id">
          <ElIcon aria-hidden="true"><Document /></ElIcon>
          {{ shortIncidentId }}
        </span>
        <span>
          <ElIcon aria-hidden="true"><Monitor /></ElIcon>
          {{ presentation.area }}
        </span>
      </div>
    </div>

    <div class="incident-detail-header__state">
      <ElTag class="incident-detail-header__tag" size="small" effect="plain" round :type="statusTagType(incident.status)">
        <ElIcon aria-hidden="true"><component :is="statusIcon(incident.status)" /></ElIcon>
        <span>{{ statusLabel(incident.status) }}</span>
      </ElTag>
      <ElTag class="incident-detail-header__tag" size="small" effect="light" round :type="severityTagType(incident.severity)">
        <ElIcon aria-hidden="true"><WarningFilled /></ElIcon>
        <span>{{ severityLabel(incident.severity) }}</span>
      </ElTag>
    </div>
  </div>
  <div v-else class="incident-detail-header incident-detail-header--empty">
    <span class="incident-detail-header__signal is-unknown" aria-hidden="true">
      <ElIcon><WarningFilled /></ElIcon>
    </span>
    <div class="incident-detail-header__content">
      <h1>{{ t('runMonitor.systemIncident') }}</h1>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { ElIcon, ElTag } from 'element-plus'
import { CircleCheck, CircleClose, Clock, Document, InfoFilled, Loading, Monitor, WarningFilled } from '@element-plus/icons-vue'

import { buildIncidentPresentation } from '../incidentPresentation'
import type { RunObserverIncident, RunObserverIncidentSeverity, RunObserverIncidentStatus } from '../runMonitorTypes'

const props = defineProps<{ incident: RunObserverIncident | null }>()
const { t } = useI18n()
const presentation = computed(() => props.incident
  ? buildIncidentPresentation(props.incident, (key, params) => t(key, params || {}))
  : { title: t('runMonitor.systemIncident'), area: t('runMonitor.businessAreaGeneral') })
const shortIncidentId = computed(() => props.incident?.fingerprint
  ? `#${props.incident.fingerprint.slice(0, 8)}`
  : '-')
function severityLabel(severity: RunObserverIncidentSeverity): string { return t(`runMonitor.severity_${severity}`) }
function severityTagType(severity: RunObserverIncidentSeverity): 'danger' | 'warning' | 'info' | 'success' {
  if (severity === 'critical' || severity === 'high') return 'danger'
  if (severity === 'medium') return 'warning'
  if (severity === 'low') return 'info'
  return 'success'
}
function statusLabel(status: RunObserverIncidentStatus): string { return t(`runMonitor.incident_${status}`) }
function statusIcon(status: RunObserverIncidentStatus) {
  if (status === 'resolved') return CircleCheck
  if (status === 'ignored') return CircleClose
  if (status === 'investigating') return Loading
  if (status === 'open') return Clock
  return InfoFilled
}
function statusTagType(status: RunObserverIncidentStatus): 'danger' | 'warning' | 'info' | 'success' {
  if (status === 'open') return 'danger'
  if (status === 'investigating') return 'warning'
  if (status === 'resolved') return 'success'
  return 'info'
}
</script>

<style scoped>
.incident-detail-header {
  display: grid;
  width: 100%;
  min-width: 0;
  grid-template-areas: "signal content state";
  grid-template-columns: 30px minmax(0, 1fr) auto;
  align-items: center;
  gap: 10px;
  padding-right: 2px;
}

.incident-detail-header__signal {
  display: grid;
  width: 30px;
  height: 30px;
  grid-area: signal;
  place-items: center;
  border: 1px solid color-mix(in srgb, var(--color-danger) 28%, transparent);
  border-radius: 9px;
  background: var(--color-danger-soft);
  color: var(--color-danger);
  font-size: 16px;
}

.incident-detail-header__signal.is-medium { border-color: color-mix(in srgb, var(--color-warning) 28%, transparent); background: var(--color-warning-soft); color: var(--color-warning); }
.incident-detail-header__signal.is-low,
.incident-detail-header__signal.is-info,
.incident-detail-header__signal.is-unknown { border-color: var(--color-border); background: var(--color-surface-muted); color: var(--color-muted); }

.incident-detail-header__content { min-width: 0; grid-area: content; }
.incident-detail-header h1 {
  overflow: hidden;
  margin: 0;
  color: var(--color-text);
  font-size: clamp(14px, 1.6vw, 16px);
  font-weight: 760;
  line-height: 1.35;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.incident-detail-header__meta {
  display: flex;
  min-width: 0;
  align-items: center;
  gap: 12px;
  margin-top: 4px;
  color: var(--color-muted);
  font-size: 10.5px;
}

.incident-detail-header__meta span {
  display: inline-flex;
  max-width: min(240px, 42vw);
  min-width: 0;
  align-items: center;
  gap: 4px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.incident-detail-header__meta .el-icon { flex: 0 0 auto; font-size: 11px; }
.incident-detail-header__meta .is-id { color: var(--color-muted); font-family: "Cascadia Code", Consolas, monospace; }
.incident-detail-header__state { display: flex; grid-area: state; align-items: center; gap: 6px; white-space: nowrap; }
.incident-detail-header__state :deep(.el-tag__content) { display: inline-flex; align-items: center; gap: 4px; }
.incident-detail-header__tag .el-icon { font-size: 12px; }
.incident-detail-header--empty { grid-template-areas: "signal content"; grid-template-columns: 30px minmax(0, 1fr); }

@media (max-width: 720px) {
  .incident-detail-header {
    grid-template-areas:
      "signal content"
      ". state";
    grid-template-columns: 28px minmax(0, 1fr);
    align-items: start;
    gap: 6px 9px;
  }
  .incident-detail-header__signal { width: 28px; height: 28px; border-radius: 8px; font-size: 15px; }
  .incident-detail-header h1 { white-space: normal; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; }
  .incident-detail-header__meta { gap: 9px; margin-top: 3px; }
  .incident-detail-header__meta span { max-width: min(210px, 48vw); }
  .incident-detail-header__state { justify-content: flex-start; padding-top: 1px; }
  .incident-detail-header--empty { grid-template-areas: "signal content"; }
}

@media (max-width: 420px) {
  .incident-detail-header__meta span { max-width: 44vw; }
  .incident-detail-header__state { flex-wrap: wrap; }
}
</style>
