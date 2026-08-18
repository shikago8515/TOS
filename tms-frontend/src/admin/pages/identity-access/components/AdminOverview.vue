<template>
  <section class="admin-overview" :aria-label="t('account.overview.title')">
    <article
      v-for="metric in metrics"
      :key="metric.key"
      class="admin-overview__metric"
      :class="`admin-overview__metric--${metric.tone}`"
    >
      <span class="admin-overview__icon" aria-hidden="true">
        <ElIcon><component :is="metric.icon" /></ElIcon>
      </span>
      <span class="admin-overview__metric-copy">
        <small>{{ metric.label }}</small>
        <span class="admin-overview__value-line">
          <strong v-if="!loading">{{ metric.value }}</strong>
          <strong v-else>—</strong>
          <span>{{ metric.detail }}</span>
        </span>
      </span>
      <ElTooltip :content="metric.hint" placement="top">
        <ElIcon class="admin-overview__info"><InfoFilled /></ElIcon>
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
  Clock,
  InfoFilled,
  UserFilled,
} from '@element-plus/icons-vue'

defineOptions({ name: 'AdminIdentityOverview' })

const props = defineProps<{
  accountTotal: number
  enabledTotal: number
  disabledTotal: number
  pendingTotal: number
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
  if (props.accountTotal <= 0) return '0%'
  return `${((value / props.accountTotal) * 100).toFixed(1)}%`
}

const metrics = computed<OverviewMetric[]>(() => [
  {
    key: 'accounts',
    label: t('account.overview.accounts'),
    value: props.accountTotal,
    detail: t('account.overview.platformAccounts'),
    hint: t('account.overview.accountsHint'),
    icon: UserFilled,
    tone: 'blue',
  },
  {
    key: 'enabled',
    label: t('account.overview.enabled'),
    value: props.enabledTotal,
    detail: t('account.overview.share', { value: percentage(props.enabledTotal) }),
    hint: t('account.overview.enabledHint'),
    icon: CircleCheckFilled,
    tone: 'green',
  },
  {
    key: 'disabled',
    label: t('account.overview.disabled'),
    value: props.disabledTotal,
    detail: t('account.overview.share', { value: percentage(props.disabledTotal) }),
    hint: t('account.overview.disabledHint'),
    icon: CircleCloseFilled,
    tone: 'orange',
  },
  {
    key: 'pending',
    label: t('account.overview.pending'),
    value: props.pendingTotal,
    detail: t('account.overview.awaitingReview'),
    hint: t('account.overview.pendingHint'),
    icon: Clock,
    tone: 'purple',
  },
])
</script>

<style scoped>
.admin-overview {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 12px;
}

.admin-overview__metric {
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

.admin-overview__icon {
  flex: 0 0 40px;
  width: 40px;
  height: 40px;
  display: grid;
  place-items: center;
  border-radius: 50%;
  font-size: 18px;
}
.admin-overview__metric--blue .admin-overview__icon { background: #edf4ff; color: #0d63d4; }
.admin-overview__metric--green .admin-overview__icon { background: #eef8ed; color: #4caf3e; }
.admin-overview__metric--orange .admin-overview__icon { background: #fff3e9; color: #ff842f; }
.admin-overview__metric--purple .admin-overview__icon { background: #f6efff; color: #7c43d6; }

.admin-overview__metric-copy { min-width: 0; }
.admin-overview__metric-copy small { display: block; color: #7d899c; font-size: 11px; }
.admin-overview__value-line { display: flex; align-items: baseline; gap: 7px; margin-top: 3px; white-space: nowrap; }
.admin-overview__value-line strong { color: #172033; font-size: 22px; line-height: 1; font-variant-numeric: tabular-nums; }
.admin-overview__value-line span { overflow: hidden; color: #8793a5; font-size: 11px; text-overflow: ellipsis; }
.admin-overview__metric--green .admin-overview__value-line span { color: #4caf3e; }
.admin-overview__metric--orange .admin-overview__value-line span { color: #ff842f; }
.admin-overview__metric--purple .admin-overview__value-line span { color: #7c43d6; }

.admin-overview__info {
  position: absolute;
  top: 9px;
  right: 9px;
  color: #9ca8b8;
  font-size: 12px;
}

:global(html.dark .admin-overview__value-line strong) { color: #e6edf7; }

@media (max-width: 1100px) {
  .admin-overview { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}

@media (max-width: 620px) {
  .admin-overview { grid-template-columns: 1fr; }
}

@media (max-height: 820px) and (min-width: 1101px) {
  .admin-overview__metric {
    min-height: 64px;
    padding: 9px 12px;
  }

  .admin-overview__icon {
    flex-basis: 36px;
    width: 36px;
    height: 36px;
    font-size: 17px;
  }
}
</style>
