<template>
  <section class="incident-occurrences-panel">
    <RunMonitorDetailHeading
      :title="t('runMonitor.occurrenceTimeline')"
      :description="t('runMonitor.occurrenceTimelineDescription')"
      tone="danger"
    >
      <template #icon><Clock /></template>
    </RunMonitorDetailHeading>

    <RunMonitorDetailSection
      v-if="orderedOccurrences.length"
      :title="t('runMonitor.occurrenceHistory')"
      :count="orderedOccurrences.length"
      compact
    >
      <ol class="incident-occurrence-timeline">
        <li
          v-for="(occurrence, index) in orderedOccurrences"
          :key="occurrenceKey(occurrence, index)"
          :class="{ 'is-latest': index === 0 }"
        >
          <div class="incident-occurrence-timeline__rail" aria-hidden="true"><span></span></div>
          <article class="incident-occurrence-card">
            <header>
              <div>
                <time>{{ formatDate(occurrence.occurredAt) }}</time>
                <ElTag v-if="index === 0" size="small" type="danger" effect="plain">
                  {{ t('runMonitor.latestOccurrence') }}
                </ElTag>
              </div>
              <strong>{{ occurrencePresentation(occurrence).title }}</strong>
            </header>
            <p>{{ occurrencePresentation(occurrence).description }}</p>
            <footer>
              <ElButton
                v-if="hasTechnicalDetails(occurrence)"
                text
                type="primary"
                @click="toggleEvidence(occurrence, index)"
              >
                {{ expandedOccurrenceId === occurrenceKey(occurrence, index)
                  ? t('runMonitor.hideTechnicalDetails')
                  : t('runMonitor.showTechnicalDetails') }}
                <ElIcon class="incident-occurrence-card__arrow" :class="{ 'is-open': expandedOccurrenceId === occurrenceKey(occurrence, index) }">
                  <ArrowDown />
                </ElIcon>
              </ElButton>
            </footer>
            <ElCollapseTransition>
              <div
                v-if="expandedOccurrenceId === occurrenceKey(occurrence, index)"
                class="incident-occurrence-evidence"
              >
                <small>{{ t('runMonitor.technicalDetails') }}</small>
                <dl class="incident-occurrence-evidence__facts">
                  <div v-if="occurrence.eventType"><dt>{{ t('runMonitor.originalIssueType') }}</dt><dd><code>{{ occurrence.eventType }}</code></dd></div>
                  <div v-if="occurrence.instanceId"><dt>{{ t('runMonitor.instance') }}</dt><dd><code>{{ occurrence.instanceId }}</code></dd></div>
                  <div v-if="occurrence.runRef"><dt>{{ t('runMonitor.linkedRun') }}</dt><dd><code>{{ occurrence.runRef.runId }}</code></dd></div>
                  <div v-if="occurrence.message"><dt>{{ t('runMonitor.originalIssueMessage') }}</dt><dd><pre>{{ occurrence.message }}</pre></dd></div>
                </dl>
                <ul v-if="occurrence.evidence.length">
                  <li v-for="(evidence, evidenceIndex) in occurrence.evidence" :key="`${evidenceIndex}:${evidence}`">
                    <pre>{{ evidence }}</pre>
                  </li>
                </ul>
              </div>
            </ElCollapseTransition>
          </article>
        </li>
      </ol>
    </RunMonitorDetailSection>

    <RunMonitorDetailSection v-else :title="t('runMonitor.occurrenceHistory')">
      <ElEmpty :description="t('runMonitor.noOccurrences')" :image-size="58" />
    </RunMonitorDetailSection>
  </section>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { ElButton, ElCollapseTransition, ElEmpty, ElIcon, ElTag } from 'element-plus'
import { ArrowDown, Clock } from '@element-plus/icons-vue'

import { buildOccurrencePresentation } from '../incidentPresentation'
import type { RunObserverIncident, RunObserverIncidentOccurrence } from '../runMonitorTypes'
import RunMonitorDetailHeading from './RunMonitorDetailHeading.vue'
import RunMonitorDetailSection from './RunMonitorDetailSection.vue'

const props = defineProps<{ incident: RunObserverIncident; occurrences: RunObserverIncidentOccurrence[] }>()
const { t, locale } = useI18n()
const expandedOccurrenceId = ref('')

const orderedOccurrences = computed(() => props.occurrences.slice().sort((left, right) => (
  safeTimestamp(right.occurredAt) - safeTimestamp(left.occurredAt)
)))

watch(orderedOccurrences, (occurrences) => {
  if (!expandedOccurrenceId.value) return
  const stillExists = occurrences.some((occurrence, index) => (
    occurrenceKey(occurrence, index) === expandedOccurrenceId.value
  ))
  if (!stillExists) expandedOccurrenceId.value = ''
})

function occurrenceKey(occurrence: RunObserverIncidentOccurrence, index: number): string {
  return occurrence.occurrenceId || `${occurrence.occurredAt}:${occurrence.eventType}:${index}`
}

function toggleEvidence(occurrence: RunObserverIncidentOccurrence, index: number): void {
  const key = occurrenceKey(occurrence, index)
  expandedOccurrenceId.value = expandedOccurrenceId.value === key ? '' : key
}

function occurrencePresentation(occurrence: RunObserverIncidentOccurrence) {
  return buildOccurrencePresentation(occurrence, props.incident, (key, params) => t(key, params || {}))
}

function hasTechnicalDetails(occurrence: RunObserverIncidentOccurrence): boolean {
  return Boolean(occurrence.eventType || occurrence.instanceId || occurrence.runRef || occurrence.message || occurrence.evidence.length)
}

function safeTimestamp(value: string): number {
  const timestamp = Date.parse(value)
  return Number.isFinite(timestamp) ? timestamp : 0
}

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
.incident-occurrences-panel { display: grid; gap: 20px; min-width: 0; }

.incident-occurrence-timeline { display: grid; gap: 14px; margin: 0; padding: 0; list-style: none; }
.incident-occurrence-timeline > li { display: grid; grid-template-columns: 28px minmax(0, 1fr); min-width: 0; }

.incident-occurrence-timeline__rail { position: relative; display: flex; justify-content: center; }
.incident-occurrence-timeline__rail::after {
  position: absolute;
  top: 30px;
  bottom: -16px;
  width: 2px;
  border-radius: 2px;
  background: linear-gradient(180deg, color-mix(in srgb, var(--color-danger) 45%, var(--color-border)) 0%, var(--color-border) 100%);
  content: '';
}

.incident-occurrence-timeline > li:last-child .incident-occurrence-timeline__rail::after { display: none; }
.incident-occurrence-timeline__rail span {
  z-index: 1;
  width: 10px;
  height: 10px;
  margin-top: 24px;
  border: 2px solid var(--color-surface);
  border-radius: 50%;
  background: var(--color-muted);
  box-shadow: 0 0 0 3px var(--color-surface-muted);
}

.incident-occurrence-timeline > li.is-latest .incident-occurrence-timeline__rail span {
  background: var(--color-danger);
  box-shadow: 0 0 0 4px var(--color-danger-soft);
}

.incident-occurrence-card {
  min-width: 0;
  padding: 16px 18px;
  border: 1px solid var(--color-border);
  border-radius: 12px;
  background: var(--color-surface);
  box-shadow: var(--shadow-sm);
  transition: transform .16s ease, box-shadow .16s ease;
}

.incident-occurrence-card:hover { transform: translateY(-1px); box-shadow: var(--shadow-md); }
.incident-occurrence-timeline > li.is-latest .incident-occurrence-card {
  border-left: 3px solid var(--color-danger);
  background: linear-gradient(135deg, var(--color-danger-soft) 0%, var(--color-surface) 42%);
}

.incident-occurrence-card header > div { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.incident-occurrence-card time { color: var(--color-muted); font-family: "Cascadia Code", Consolas, monospace; font-size: 11px; }
.incident-occurrence-card header > strong { display: block; margin-top: 8px; color: var(--color-text); font-size: 13.5px; font-weight: 750; overflow-wrap: anywhere; }
.incident-occurrence-card > p { margin: 8px 0 0; color: var(--color-muted); font-size: 12.5px; line-height: 1.65; white-space: pre-wrap; overflow-wrap: anywhere; }
.incident-occurrence-card footer { display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: 8px 12px; margin-top: 10px; }
.incident-occurrence-card footer :deep(.el-button) { margin-left: auto; padding: 4px 2px; font-size: 11px; }
.incident-occurrence-card__arrow { margin-left: 3px; transition: transform .18s ease; }
.incident-occurrence-card__arrow.is-open { transform: rotate(180deg); }

.incident-occurrence-evidence { margin-top: 12px; padding-top: 12px; border-top: 1px solid var(--color-border); }
.incident-occurrence-evidence > small { color: var(--color-muted); font-size: 10.5px; font-weight: 750; }
.incident-occurrence-evidence__facts { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; margin: 8px 0 0; }
.incident-occurrence-evidence__facts > div { min-width: 0; padding: 9px 10px; border: 1px solid var(--color-border); border-radius: 8px; background: var(--color-surface-muted); }
.incident-occurrence-evidence__facts dt { color: var(--color-muted); font-size: 9.5px; }
.incident-occurrence-evidence__facts dd { min-width: 0; margin: 4px 0 0; }
.incident-occurrence-evidence__facts code, .incident-occurrence-evidence__facts pre { display: block; overflow: auto; margin: 0; color: var(--color-text); font: 10px/1.5 "Cascadia Code", Consolas, monospace; white-space: pre-wrap; overflow-wrap: anywhere; }
.incident-occurrence-evidence ul { display: grid; gap: 8px; max-height: 320px; margin: 8px 0 0; padding: 0; overflow: auto; list-style: none; }
.incident-occurrence-evidence li { overflow: hidden; border: 1px solid var(--color-border); border-radius: 8px; background: var(--color-surface); }
.incident-occurrence-evidence pre { overflow: auto; margin: 0; padding: 10px 11px; color: var(--color-text); font: 10.5px/1.6 "Cascadia Code", Consolas, monospace; white-space: pre-wrap; overflow-wrap: anywhere; }

@media (max-width: 640px) {
  .incident-occurrence-timeline > li { grid-template-columns: 20px minmax(0, 1fr); }
  .incident-occurrence-card footer :deep(.el-button) { width: 100%; margin-left: 0; justify-content: flex-start; }
  .incident-occurrence-evidence__facts { grid-template-columns: 1fr; }
}
</style>
