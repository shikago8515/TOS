<template>
  <section class="organization-overview" :aria-label="t('organization.overview.title')">
    <article
      v-for="metric in metrics"
      :key="metric.key"
      class="organization-overview__metric"
      :class="`organization-overview__metric--${metric.tone}`"
    >
      <span class="organization-overview__icon" aria-hidden="true">
        <ElIcon><component :is="metric.icon" /></ElIcon>
      </span>
      <span class="organization-overview__copy">
        <small>{{ metric.label }}</small>
        <span class="organization-overview__value-line">
          <strong>{{ loading ? '—' : metric.value }}</strong>
          <span>{{ metric.detail }}</span>
        </span>
      </span>
      <ElTooltip :content="metric.hint" placement="top">
        <ElIcon class="organization-overview__info"><InfoFilled /></ElIcon>
      </ElTooltip>
    </article>
  </section>
</template>

<script setup lang="ts">
import { computed, type Component } from 'vue'
import { useI18n } from 'vue-i18n'
import { ElIcon, ElTooltip } from 'element-plus'
import {
  CircleCheckFilled,
  CircleCloseFilled,
  InfoFilled,
  OfficeBuilding,
  SetUp,
} from '@element-plus/icons-vue'

defineOptions({ name: 'AdminOrganizationOverview' })

const props = defineProps<{
  total: number
  enabledTotal: number
  disabledTotal: number
  factoryTotal: number
  loading: boolean
}>()

const { t } = useI18n()

interface OverviewMetric {
  key: string
  label: string
  value: number
  detail: string
  hint: string
  icon: Component
  tone: 'blue' | 'green' | 'orange' | 'purple'
}

function percentage(value: number): string {
  if (props.total <= 0) return '0%'
  return `${((value / props.total) * 100).toFixed(1)}%`
}

const metrics = computed<OverviewMetric[]>(() => [
  {
    key: 'total',
    label: t('organization.overview.total'),
    value: props.total,
    detail: t('organization.overview.current'),
    hint: t('organization.overview.totalHint'),
    icon: OfficeBuilding,
    tone: 'blue',
  },
  {
    key: 'enabled',
    label: t('organization.overview.enabled'),
    value: props.enabledTotal,
    detail: t('organization.overview.share', { value: percentage(props.enabledTotal) }),
    hint: t('organization.overview.enabledHint'),
    icon: CircleCheckFilled,
    tone: 'green',
  },
  {
    key: 'disabled',
    label: t('organization.overview.disabled'),
    value: props.disabledTotal,
    detail: t('organization.overview.share', { value: percentage(props.disabledTotal) }),
    hint: t('organization.overview.disabledHint'),
    icon: CircleCloseFilled,
    tone: 'orange',
  },
  {
    key: 'factory',
    label: t('organization.overview.factories'),
    value: props.factoryTotal,
    detail: t('organization.overview.share', { value: percentage(props.factoryTotal) }),
    hint: t('organization.overview.factoriesHint'),
    icon: SetUp,
    tone: 'purple',
  },
])
</script>

<style scoped>
.organization-overview {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 12px;
}

.organization-overview__metric {
  position: relative;
  min-width: 0;
  min-height: 72px;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 11px 13px;
  border: 1px solid var(--el-border-color-lighter, #e3e9f1);
  border-radius: 12px;
  background: var(--el-bg-color, #fff);
  box-shadow: 0 4px 12px rgba(34, 53, 82, 0.025);
}

.organization-overview__icon {
  flex: 0 0 40px;
  width: 40px;
  height: 40px;
  display: grid;
  place-items: center;
  border-radius: 50%;
  font-size: 18px;
}
.organization-overview__metric--blue .organization-overview__icon { color: #0d63d4; background: #edf4ff; }
.organization-overview__metric--green .organization-overview__icon { color: #4caf3e; background: #eef8ed; }
.organization-overview__metric--orange .organization-overview__icon { color: #ff842f; background: #fff3e9; }
.organization-overview__metric--purple .organization-overview__icon { color: #7c43d6; background: #f6efff; }

.organization-overview__copy { min-width: 0; }
.organization-overview__copy small { display: block; color: #7d899c; font-size: 11px; }
.organization-overview__value-line { display: flex; align-items: baseline; gap: 7px; margin-top: 3px; white-space: nowrap; }
.organization-overview__value-line strong { color: #172033; font-size: 22px; line-height: 1; font-variant-numeric: tabular-nums; }
.organization-overview__value-line span { overflow: hidden; color: #8793a5; font-size: 11px; text-overflow: ellipsis; }
.organization-overview__metric--green .organization-overview__value-line span { color: #4caf3e; }
.organization-overview__metric--orange .organization-overview__value-line span { color: #ff842f; }
.organization-overview__metric--purple .organization-overview__value-line span { color: #7c43d6; }

.organization-overview__info {
  position: absolute;
  top: 9px;
  right: 9px;
  color: #9ca8b8;
  font-size: 12px;
}

:global(html.dark .organization-overview__value-line strong) { color: #e6edf7; }

@media (max-width: 1100px) {
  .organization-overview { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}

@media (max-width: 620px) {
  .organization-overview { grid-template-columns: 1fr; }
}

@media (max-height: 820px) and (min-width: 1101px) {
  .organization-overview__metric { min-height: 64px; padding: 9px 12px; }
  .organization-overview__icon { flex-basis: 36px; width: 36px; height: 36px; font-size: 17px; }
}
</style>
