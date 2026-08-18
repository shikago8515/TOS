<template>
  <header class="hd-dashboard-header">
    <div class="hd-dashboard-header__branding">
      <div class="hd-dashboard-header__title-row">
        <h1 class="hd-dashboard-header__title">{{ t('dashboardTitle') }}</h1>
        <div class="hd-dashboard-header__live-status">
          <span class="hd-live-dot" />
          <span class="hd-live-text">{{ t('liveSync') }}</span>
        </div>
      </div>
      <p class="hd-dashboard-header__subtitle">{{ t('dashboardSubtitle') }}</p>
    </div>

    <div class="hd-dashboard-filters" role="group" :aria-label="t('dashboardTitle')">
      <!-- Range Segmented / Select Filter -->
      <div class="hd-filter-pill">
        <el-icon class="hd-filter-icon"><Calendar /></el-icon>
        <el-select
          v-model="rangeModel"
          class="hd-dashboard-filter hd-dashboard-filter--range"
          :aria-label="t('dateRange')"
        >
          <el-option :label="t('recent7Days')" :value="7" />
          <el-option :label="t('currentMonth')" :value="30" />
          <el-option :label="t('recent90Days')" :value="90" />
        </el-select>
      </div>

      <!-- Department / Owner Filter -->
      <div class="hd-filter-pill">
        <el-icon class="hd-filter-icon"><User /></el-icon>
        <el-select
          v-model="personModel"
          class="hd-dashboard-filter hd-dashboard-filter--department"
          :aria-label="t('owner')"
          filterable
        >
          <el-option :label="t('allDepartments')" value="all" />
          <el-option
            v-for="person in people"
            :key="person.value"
            :label="person.label"
            :value="person.value"
          />
        </el-select>
      </div>

      <!-- Module Filter -->
      <div class="hd-filter-pill">
        <el-icon class="hd-filter-icon"><Grid /></el-icon>
        <el-select
          v-model="moduleModel"
          class="hd-dashboard-filter hd-dashboard-filter--module"
          :aria-label="t('module')"
          filterable
        >
          <el-option :label="t('allModules')" value="all" />
          <el-option
            v-for="module in modules"
            :key="module.value"
            :label="module.label"
            :value="module.value"
          />
        </el-select>
      </div>

      <!-- Auto-refresh interval dropdown -->
      <el-dropdown trigger="click" @command="handleAutoRefreshChange">
        <button
          type="button"
          class="hd-autorefresh-btn"
          :class="{ 'is-active': autoRefreshInterval > 0 }"
          :title="t('autoRefresh')"
        >
          <el-icon><Timer /></el-icon>
          <span class="hd-autorefresh-label">
            {{ autoRefreshIntervalLabel }}
          </span>
          <el-icon class="hd-dropdown-arrow"><ArrowDown /></el-icon>
        </button>
        <template #dropdown>
          <el-dropdown-menu>
            <el-dropdown-item :command="0" :class="{ 'is-selected': autoRefreshInterval === 0 }">
              {{ t('refreshOff') }}
            </el-dropdown-item>
            <el-dropdown-item :command="60" :class="{ 'is-selected': autoRefreshInterval === 60 }">
              {{ t('refresh1m') }}
            </el-dropdown-item>
            <el-dropdown-item :command="300" :class="{ 'is-selected': autoRefreshInterval === 300 }">
              {{ t('refresh5m') }}
            </el-dropdown-item>
            <el-dropdown-item :command="900" :class="{ 'is-selected': autoRefreshInterval === 900 }">
              {{ t('refresh15m') }}
            </el-dropdown-item>
          </el-dropdown-menu>
        </template>
      </el-dropdown>

      <!-- Manual Refresh Button -->
      <button
        type="button"
        class="hd-manual-refresh-btn flex-center"
        :class="{ 'is-loading': loading }"
        :title="t('refresh')"
        :disabled="loading"
        @click="$emit('refresh')"
      >
        <el-icon :class="{ 'is-spinning': loading }"><Refresh /></el-icon>
      </button>

      <!-- Export Report Button -->
      <el-button
        class="hd-dashboard-export"
        type="primary"
        :icon="Download"
        :disabled="loading"
        :title="t('lastUpdated', { time: lastUpdatedLabel })"
        @click="$emit('export')"
      >
        <span>{{ t('exportReport') }}</span>
      </el-button>
    </div>
  </header>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import {
  ArrowDown,
  Calendar,
  Download,
  Grid,
  Refresh,
  Timer,
  User,
} from '@element-plus/icons-vue'

import type { HomeDateRangeDays } from '../homeAnalytics'
import { useHomeCopy } from '../homeCopy'

const props = withDefaults(
  defineProps<{
    loading: boolean
    lastUpdatedLabel: string
    rangeDays: HomeDateRangeDays
    personFilter: string
    moduleFilter: string
    people: Array<{ value: string; label: string }>
    modules: Array<{ value: string; label: string }>
    autoRefreshInterval?: number
  }>(),
  {
    autoRefreshInterval: 0,
  },
)

const emit = defineEmits<{
  'update:rangeDays': [value: HomeDateRangeDays]
  'update:personFilter': [value: string]
  'update:moduleFilter': [value: string]
  'update:autoRefreshInterval': [value: number]
  export: []
  refresh: []
}>()

const { t } = useHomeCopy()

const rangeModel = computed({
  get: () => props.rangeDays,
  set: (value: HomeDateRangeDays) => emit('update:rangeDays', value),
})

const personModel = computed({
  get: () => props.personFilter,
  set: (value: string) => emit('update:personFilter', value),
})

const moduleModel = computed({
  get: () => props.moduleFilter,
  set: (value: string) => emit('update:moduleFilter', value),
})

const autoRefreshIntervalLabel = computed(() => {
  if (props.autoRefreshInterval === 60) return t('refresh1m')
  if (props.autoRefreshInterval === 300) return t('refresh5m')
  if (props.autoRefreshInterval === 900) return t('refresh15m')
  return t('autoRefresh')
})

function handleAutoRefreshChange(interval: number) {
  emit('update:autoRefreshInterval', interval)
}
</script>
