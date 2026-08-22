<template>
  <ElTimeline v-if="events.length" class="knowledge-audit-timeline">
    <ElTimelineItem
      v-for="event in sortedEvents"
      :key="event.eventId || `${event.revision}-${event.createdAt}`"
      :timestamp="formatDate(event.createdAt)"
      placement="top"
      hollow
    >
      <article>
        <header>
          <strong>{{ eventLabel(event.eventType) }}</strong>
          <span>r{{ event.revision }}</span>
        </header>
        <p>{{ event.reason || '-' }}</p>
        <small>{{ event.actor || '-' }}</small>
      </article>
    </ElTimelineItem>
  </ElTimeline>
  <ElEmpty v-else :description="t('runMonitor.knowledgeNoAudit')" :image-size="56" />
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { ElEmpty, ElTimeline, ElTimelineItem } from 'element-plus'

import type { KnowledgeAuditEvent } from '../knowledgeTypes'

const props = defineProps<{ events: KnowledgeAuditEvent[] }>()
const { t, locale } = useI18n()
const sortedEvents = computed(() => props.events.slice().sort((left, right) => (
  left.revision - right.revision || Date.parse(left.createdAt) - Date.parse(right.createdAt)
)))

function eventLabel(eventType: string): string {
  const known = new Set([
    'candidate.created', 'candidate.reviewed', 'candidate.rejected',
    'verification.passed', 'verification.failed', 'knowledge.activated',
    'knowledge.stale', 'knowledge.superseded',
  ])
  return known.has(eventType) ? t(`runMonitor.knowledgeEvent_${eventType.replaceAll('.', '_')}`) : eventType
}

function formatDate(value: string): string {
  const timestamp = Date.parse(value)
  if (!Number.isFinite(timestamp)) return '-'
  return new Intl.DateTimeFormat(locale.value === 'en' ? 'en-GB' : 'zh-CN', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(timestamp)
}
</script>

<style scoped>
.knowledge-audit-timeline { padding: 8px 6px 0; }
.knowledge-audit-timeline article { padding: 9px 11px; border: 1px solid #e2e8ef; border-radius: 8px; background: #fff; }
.knowledge-audit-timeline header { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
.knowledge-audit-timeline strong { color: #33435a; font-size: 11px; }
.knowledge-audit-timeline header span { color: #0b817c; font-family: ui-monospace, SFMono-Regular, Consolas, monospace; font-size: 9px; }
.knowledge-audit-timeline p { margin: 7px 0 4px; color: #5a697d; font-size: 11px; line-height: 1.5; }
.knowledge-audit-timeline small { color: #8a97a7; font-size: 9px; }
:global(html.dark) .knowledge-audit-timeline article { border-color: #343d49; background: #171c23; }
:global(html.dark) .knowledge-audit-timeline strong { color: #dce5ef; }
</style>
