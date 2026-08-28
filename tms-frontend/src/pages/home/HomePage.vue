<template>
  <section class="home-page">
    <!-- 1. Header Toolbar with Live Sync Status, Auto-Refresh & Capsule Filters -->
    <DashboardHeader
      v-model:range-days="rangeDays"
      v-model:person-filter="personFilter"
      v-model:module-filter="moduleFilter"
      v-model:auto-refresh-interval="autoRefreshInterval"
      :loading="loading"
      :last-updated-label="lastUpdatedLabel"
      :people="peopleOptions"
      :modules="moduleOptions"
      @export="exportDashboardReport"
      @refresh="loadDashboardData"
    />

    <!-- Load Error Alert -->
    <el-alert
      v-if="loadError"
      class="home-alert"
      type="warning"
      show-icon
      :closable="false"
      :title="loadError"
    />

    <!-- Shimmering Skeleton Loader on initial mount/empty data -->
    <HomeSkeleton v-if="loading && isInitialLoading" />

    <template v-else>
      <!-- 2. Compressed Core Value & Live Operational Metric Cards -->
      <KpiSummary
        :metrics="metricTiles"
        :value-summary="valueBaselineSummary"
        :baseline-as-of="valueBaselineAsOf"
        :activity-summary="activitySummary"
        :total-people="personRows.length"
        :range-label="rangeLabel"
        :format-hours="formatHours"
        :format-rate="formatHomeRate"
      />

      <!-- 3. 人员动态看板 -->
      <HomePeopleLiveBoard
        :people="personRows"
        :active-count="activePeopleCount"
        :range-label="rangeLabel"
        :format-time="formatTime"
      />

      <!-- 4. Business Scenario Fast Launchpad (with Favorites & Pinning) -->
      <ScenarioQuickLaunch />

      <!-- 5. Visual Trend Analytics & Value Contribution Ranking -->
      <div class="hd-dashboard-grid hd-dashboard-grid--primary">
        <TrendPanel :buckets="trendBuckets" :range-label="rangeLabel" />
        <ValueContributionRanking
          :rows="valueContributionRows"
          :total-saved-hours="valueBaselineSummary.monthlySavedHours"
          :baseline-as-of="valueBaselineAsOf"
          :format-hours="formatHours"
          :format-rate="formatHomeRate"
        />
      </div>

      <!-- 6. Comprehensive Module Execution & Value Details (with Search & Sorting) -->
      <DetailTable
        :rows="detailTableRows"
        :format-rate="formatHomeRate"
        :format-duration="formatDuration"
        :format-hours="formatHours"
      />
    </template>
  </section>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'

import DashboardHeader from './components/DashboardHeader.vue'
import DetailTable from './components/DetailTable.vue'
import HomePeopleLiveBoard from './components/HomePeopleLiveBoard.vue'
import HomeSkeleton from './components/HomeSkeleton.vue'
import KpiSummary from './components/KpiSummary.vue'
import ScenarioQuickLaunch from './components/ScenarioQuickLaunch.vue'
import TrendPanel from './components/TrendPanel.vue'
import ValueContributionRanking from './components/ValueContributionRanking.vue'
import { useHomeDashboard } from './composables/useHomeDashboard'
import { useHomeCopy } from './homeCopy'

import './homeDashboard.scss'

const { isEnglish } = useHomeCopy()
const autoRefreshInterval = ref<number>(0)
let timerId: ReturnType<typeof setInterval> | null = null

const {
  loading,
  loadError,
  lastUpdatedLabel,
  rangeLabel,
  rangeDays,
  personFilter,
  moduleFilter,
  moduleOptions,
  metricTiles,
  activitySummary,
  trendBuckets,
  detailTableRows,
  personRows,
  activePeopleCount,
  valueBaselineSummary,
  valueContributionRows,
  valueBaselineAsOf,
  loadDashboardData,
  exportDashboardReport,
  formatActivityTime,
  formatHomeDuration,
  formatHomeHours,
  formatHomeRate,
} = useHomeDashboard()

const isInitialLoading = computed(() => detailTableRows.value.length === 0 && !loadError.value)

const peopleOptions = computed(() => personRows.value.map((person) => ({
  value: person.id,
  label: person.name,
})))

function formatDuration(durationMs: number | null): string {
  return formatHomeDuration(durationMs, isEnglish.value)
}

function formatHours(hours: number): string {
  return formatHomeHours(hours, isEnglish.value)
}

function formatTime(value?: string): string {
  return formatActivityTime(value, isEnglish.value)
}

// Auto Refresh Timer Management
watch(autoRefreshInterval, (sec) => {
  if (timerId) {
    clearInterval(timerId)
    timerId = null
  }
  if (sec > 0) {
    timerId = setInterval(() => {
      void loadDashboardData()
    }, sec * 1000)
  }
}, { immediate: true })

onBeforeUnmount(() => {
  if (timerId) {
    clearInterval(timerId)
    timerId = null
  }
})
</script>
