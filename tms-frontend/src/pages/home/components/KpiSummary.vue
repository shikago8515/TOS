<template>
  <section class="hd-kpi-summary hd-kpi-summary--compact" :aria-label="t('dashboardTitle')">
    <!-- 1. Hero Compact Value Card (预计月节省工时) -->
    <article v-if="primaryMetric" class="hd-kpi-card hd-kpi-card--primary-compact">
      <div class="hd-kpi-card__primary-glow" />
      <div class="hd-kpi-card__compact-content">
        <div class="hd-kpi-card__compact-head">
          <span class="hd-kpi-card__compact-badge">
            <el-icon><Lightning /></el-icon>
            {{ isEnglish ? 'Core Efficiency' : '核心能效' }}
          </span>
          <span v-if="valueSummary.reductionRate !== null" class="hd-kpi-card__compact-reduction">
            {{ t('workloadReduction', { rate: formatRate(valueSummary.reductionRate) }) }}
          </span>
        </div>

        <div class="hd-kpi-card__compact-body">
          <div class="hd-kpi-card__compact-val-row">
            <strong class="hd-kpi-card__compact-val">{{ primaryMetric.value }}</strong>
            <span class="hd-kpi-card__compact-unit">{{ primaryMetric.unit }}</span>
          </div>
          <span class="hd-kpi-card__compact-label">{{ primaryMetric.label }}</span>
        </div>

        <!-- Inline Workload Compression Bar -->
        <div v-if="valueSummary.available" class="hd-kpi-card__compact-footer">
          <div class="hd-compact-meter">
            <div class="hd-compact-meter__bar">
              <div class="hd-compact-meter__fill" :style="{ width: automatedWorkloadWidth }" />
            </div>
            <span class="hd-compact-meter__text">
              {{ formatHours(valueSummary.monthlyManualHours) }}h → {{ formatHours(valueSummary.monthlyAutomatedHours) }}h
            </span>
          </div>
        </div>
      </div>
    </article>

    <!-- 2. 当前范围处理次数 -->
    <article class="hd-kpi-card hd-kpi-card--mini" data-tone="primary">
      <div class="hd-kpi-card__mini-head">
        <div class="hd-kpi-card__mini-icon">
          <el-icon><Calendar /></el-icon>
        </div>
        <span class="hd-kpi-card__mini-label">{{ t('periodRuns', { range: rangeLabel }) }}</span>
      </div>
      <div class="hd-kpi-card__mini-body">
        <strong class="hd-kpi-card__mini-val">{{ activitySummary.total }}</strong>
        <span class="hd-kpi-card__mini-unit">{{ t('runsLabel') }}</span>
      </div>
      <span class="hd-kpi-card__mini-sub">{{ t('fromHistoryDesc') }}</span>
    </article>

    <!-- 3. 当前范围成功次数 -->
    <article class="hd-kpi-card hd-kpi-card--mini" data-tone="success">
      <div class="hd-kpi-card__mini-head">
        <div class="hd-kpi-card__mini-icon">
          <el-icon><CircleCheckFilled /></el-icon>
        </div>
        <span class="hd-kpi-card__mini-label">{{ t('periodSuccess', { range: rangeLabel }) }}</span>
      </div>
      <div class="hd-kpi-card__mini-body">
        <strong class="hd-kpi-card__mini-val is-success">{{ activitySummary.success }}</strong>
        <span class="hd-kpi-card__mini-unit">{{ t('runsLabel') }}</span>
      </div>
      <span class="hd-kpi-card__mini-sub">{{ t('completedRunsDesc') }}</span>
    </article>

    <!-- 4. 当前范围失败次数，可跳转查看明细 -->
    <RouterLink
      to="/download-center"
      class="hd-kpi-card hd-kpi-card--mini is-clickable"
      :data-tone="activitySummary.failed > 0 ? 'danger' : 'info'"
    >
      <div class="hd-kpi-card__mini-head">
        <div class="hd-kpi-card__mini-icon">
          <el-icon><WarningFilled /></el-icon>
        </div>
        <span class="hd-kpi-card__mini-label">{{ t('periodFailed', { range: rangeLabel }) }}</span>
      </div>
      <div class="hd-kpi-card__mini-body">
        <strong class="hd-kpi-card__mini-val" :class="{ 'is-danger': activitySummary.failed > 0 }">
          {{ activitySummary.failed }}
        </strong>
        <span class="hd-kpi-card__mini-unit">{{ t('runsLabel') }}</span>
      </div>
      <span class="hd-kpi-card__mini-sub">{{ t('needCheckError') }}</span>
    </RouterLink>

    <!-- 5. Active People -->
    <article class="hd-kpi-card hd-kpi-card--mini" data-tone="info">
      <div class="hd-kpi-card__mini-head">
        <div class="hd-kpi-card__mini-icon">
          <el-icon><UserFilled /></el-icon>
        </div>
        <span class="hd-kpi-card__mini-label">{{ t('periodPeople', { range: rangeLabel }) }}</span>
      </div>
      <div class="hd-kpi-card__mini-body">
        <strong class="hd-kpi-card__mini-val">{{ activitySummary.activePeople }}/{{ totalPeople }}</strong>
        <span class="hd-kpi-card__mini-unit">{{ t('peopleUnit') }}</span>
      </div>
      <span class="hd-kpi-card__mini-sub">{{ t('peopleActiveDesc', { range: rangeLabel }) }}</span>
    </article>
  </section>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { RouterLink } from 'vue-router'
import {
  Calendar,
  CircleCheckFilled,
  Lightning,
  UserFilled,
  WarningFilled,
} from '@element-plus/icons-vue'

import type { HomeMetricTile } from '../composables/useHomeDashboard'
import { useHomeCopy } from '../homeCopy'
import type { HomeValueBaselineSummary } from '../homeValueBaseline'

const props = defineProps<{
  metrics: HomeMetricTile[]
  valueSummary: HomeValueBaselineSummary
  baselineAsOf: string
  activitySummary: {
    total: number
    success: number
    failed: number
    running: number
    pending: number
    activePeople: number
    activeModules: number
  }
  totalPeople: number
  rangeLabel: string
  formatHours: (hours: number) => string
  formatRate: (rate: number | null) => string
}>()

const { isEnglish, t } = useHomeCopy()
const primaryMetric = computed(() => props.metrics.find((metric) => metric.isPrimary))
const automatedWorkloadWidth = computed(() => {
  if (props.valueSummary.monthlyManualHours <= 0) return '0%'
  const rate = props.valueSummary.monthlyAutomatedHours / props.valueSummary.monthlyManualHours
  return `${Math.min(Math.max(rate * 100, 4), 100)}%`
})
</script>
