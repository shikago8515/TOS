<template>
  <section class="hd-panel hd-detail-panel" aria-labelledby="home-detail-title">
    <header class="hd-panel__header hd-detail-header-wrap">
      <div class="hd-detail-header">
        <div class="hd-detail-header__icon flex-center">
          <el-icon><List /></el-icon>
        </div>
        <div>
          <h2 id="home-detail-title">{{ t('moduleDetailsTitle') }}</h2>
          <p>{{ t('moduleDetailsSubtitle') }}</p>
        </div>
      </div>

      <!-- Search & Sorting Controls -->
      <div class="hd-detail-controls">
        <!-- Search Input -->
        <div class="hd-table-search">
          <el-icon class="hd-table-search__icon"><Search /></el-icon>
          <input
            v-model="searchQuery"
            type="text"
            class="hd-table-search__input"
            :placeholder="t('searchPlaceholder')"
            :aria-label="t('searchPlaceholder')"
          />
          <button
            v-if="searchQuery"
            type="button"
            class="hd-table-search__clear flex-center"
            @click="searchQuery = ''"
          >
            <el-icon><CircleClose /></el-icon>
          </button>
        </div>

        <!-- Sort Segmented Dropdown / Group -->
        <div class="hd-sort-group">
          <button
            type="button"
            class="hd-sort-btn"
            :class="{ 'is-active': sortField === 'default' }"
            @click="setSort('default')"
          >
            {{ t('sortDefault') }}
          </button>
          <button
            type="button"
            class="hd-sort-btn"
            :class="{ 'is-active': sortField === 'savedHours' }"
            @click="setSort('savedHours')"
          >
            {{ t('sortSavedHours') }}
            <el-icon v-if="sortField === 'savedHours'" class="hd-sort-icon">
              <Bottom v-if="sortOrder === 'desc'" /><Top v-else />
            </el-icon>
          </button>
          <button
            type="button"
            class="hd-sort-btn"
            :class="{ 'is-active': sortField === 'runs' }"
            @click="setSort('runs')"
          >
            {{ t('sortRuns') }}
            <el-icon v-if="sortField === 'runs'" class="hd-sort-icon">
              <Bottom v-if="sortOrder === 'desc'" /><Top v-else />
            </el-icon>
          </button>
          <button
            type="button"
            class="hd-sort-btn"
            :class="{ 'is-active': sortField === 'rate' }"
            @click="setSort('rate')"
          >
            {{ t('sortSuccessRate') }}
            <el-icon v-if="sortField === 'rate'" class="hd-sort-icon">
              <Bottom v-if="sortOrder === 'desc'" /><Top v-else />
            </el-icon>
          </button>
        </div>

        <!-- Count Badge -->
        <span class="hd-panel__range-badge">
          <strong>{{ filteredAndSortedRows.length }}</strong> / {{ rows.length }} {{ isEnglish ? 'Projects' : '项' }}
        </span>
      </div>
    </header>

    <div v-if="filteredAndSortedRows.length" class="hd-detail-table-wrap">
      <table class="hd-detail-table">
        <thead>
          <tr>
            <th scope="col" class="is-clickable" @click="setSort('module')">
              {{ t('module') }}
              <el-icon v-if="sortField === 'module'" class="hd-th-sort">
                <Bottom v-if="sortOrder === 'desc'" /><Top v-else />
              </el-icon>
            </th>
            <th scope="col">{{ t('owner') }}</th>
            <th scope="col" class="is-clickable" @click="setSort('savedHours')">
              {{ t('monthlySavedHours') }}
              <el-icon v-if="sortField === 'savedHours'" class="hd-th-sort">
                <Bottom v-if="sortOrder === 'desc'" /><Top v-else />
              </el-icon>
            </th>
            <th scope="col">{{ t('workloadChange') }}</th>
            <th scope="col" class="is-clickable" @click="setSort('runs')">
              {{ t('executionCount') }}
              <el-icon v-if="sortField === 'runs'" class="hd-th-sort">
                <Bottom v-if="sortOrder === 'desc'" /><Top v-else />
              </el-icon>
            </th>
            <th scope="col" class="is-clickable" @click="setSort('rate')">
              {{ t('successRate') }}
              <el-icon v-if="sortField === 'rate'" class="hd-th-sort">
                <Bottom v-if="sortOrder === 'desc'" /><Top v-else />
              </el-icon>
            </th>
            <th scope="col">{{ t('averageDuration') }}</th>
            <th scope="col">{{ t('kpiEstimatedCost') }}</th>
            <th scope="col">{{ t('healthStatus') }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="row in filteredAndSortedRows" :key="row.id" class="hd-detail-table__row">
            <td>
              <RouterLink :to="row.path" class="hd-detail-table__module">
                <span>{{ row.moduleLabel }}</span>
                <el-icon class="hd-detail-table__link-icon"><ArrowRight /></el-icon>
              </RouterLink>
            </td>
            <td>
              <span class="hd-owner-tag">{{ row.personLabel }}</span>
            </td>
            <td>
              <span v-if="row.baselineConfigured" class="hd-value-cell">
                <strong class="hd-value-num">{{ formatHours(row.monthlySavedHours) }}</strong>
                <small class="hd-value-unit">{{ t('hoursPerMonthUnit') }}</small>
              </span>
              <span v-else class="hd-baseline-cell">
                <strong>--</strong>
                <small>{{ t('baselineToComplete') }}</small>
              </span>
            </td>
            <td>
              <div v-if="row.baselineConfigured" class="hd-workload-change">
                <span class="hd-workload-val hd-workload-val--manual">{{ formatHours(row.monthlyManualHours) }}</span>
                <el-icon class="hd-workload-arrow"><Right /></el-icon>
                <span class="hd-workload-val hd-workload-val--auto">{{ formatHours(row.monthlyAutomatedHours) }}</span>
                <small class="hd-workload-unit">{{ t('hoursUnit') }}</small>
              </div>
              <span v-else class="hd-workload-empty">--</span>
            </td>
            <td>
              <strong class="hd-runs-num">{{ row.total }}</strong>
            </td>
            <td>
              <span
                class="hd-rate-pill"
                :class="{
                  'is-high': (row.successRate || 0) >= 0.9,
                  'is-mid': (row.successRate || 0) >= 0.7 && (row.successRate || 0) < 0.9,
                  'is-low': (row.successRate || 0) < 0.7 && row.successRate !== null,
                  'is-none': row.successRate === null
                }"
              >
                {{ formatRate(row.successRate) }}
              </span>
            </td>
            <td>
              <span class="hd-duration-text">{{ formatDuration(row.averageDurationMs) }}</span>
            </td>
            <td>
              <span class="hd-baseline-cell">
                <strong>--</strong>
                <small>{{ t('laborRatePending') }}</small>
              </span>
            </td>
            <td>
              <span class="hd-health" :data-health="row.health">
                <span class="hd-health-dot" />
                <span class="hd-health-text">{{ healthLabel(row.health) }}</span>
              </span>
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <!-- Empty Search State -->
    <div v-else class="hd-empty-state hd-empty-state--table">
      <div class="hd-empty-state__icon flex-center">
        <el-icon><Search /></el-icon>
      </div>
      <strong>{{ t('noRecords') }}</strong>
      <span>{{ t('adjustFilters') }}</span>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { RouterLink } from 'vue-router'
import {
  ArrowRight,
  Bottom,
  CircleClose,
  List,
  Right,
  Search,
  Top,
} from '@element-plus/icons-vue'

import type { HomeModuleHealth } from '../homeAnalytics'
import type { HomeValueDetailRow } from '../composables/useHomeDashboard'
import { useHomeCopy } from '../homeCopy'

const props = defineProps<{
  rows: HomeValueDetailRow[]
  formatRate: (rate: number | null) => string
  formatDuration: (durationMs: number | null) => string
  formatHours: (hours: number) => string
}>()

const { isEnglish, t } = useHomeCopy()
const searchQuery = ref('')
const sortField = ref<'default' | 'savedHours' | 'runs' | 'rate' | 'module'>('default')
const sortOrder = ref<'desc' | 'asc'>('desc')

function setSort(field: 'default' | 'savedHours' | 'runs' | 'rate' | 'module') {
  if (sortField.value === field) {
    if (field === 'default') return
    sortOrder.value = sortOrder.value === 'desc' ? 'asc' : 'desc'
  } else {
    sortField.value = field
    // Default to asc for rate if clicked first, to quickly find trouble spots; else desc
    sortOrder.value = 'desc'
  }
}

const filteredAndSortedRows = computed(() => {
  let list = [...props.rows]

  // Filter
  const q = searchQuery.value.trim().toLowerCase()
  if (q) {
    list = list.filter((row) =>
      row.moduleLabel.toLowerCase().includes(q)
      || row.personLabel.toLowerCase().includes(q)
      || row.id.toLowerCase().includes(q),
    )
  }

  // Sort
  if (sortField.value === 'savedHours') {
    list.sort((a, b) => {
      const diff = a.monthlySavedHours - b.monthlySavedHours
      return sortOrder.value === 'desc' ? -diff : diff
    })
  } else if (sortField.value === 'runs') {
    list.sort((a, b) => {
      const diff = a.total - b.total
      return sortOrder.value === 'desc' ? -diff : diff
    })
  } else if (sortField.value === 'rate') {
    list.sort((a, b) => {
      const rateA = a.successRate ?? -1
      const rateB = b.successRate ?? -1
      const diff = rateA - rateB
      return sortOrder.value === 'desc' ? -diff : diff
    })
  } else if (sortField.value === 'module') {
    list.sort((a, b) => {
      const diff = a.moduleLabel.localeCompare(b.moduleLabel)
      return sortOrder.value === 'desc' ? -diff : diff
    })
  }

  return list
})

function healthLabel(health: HomeModuleHealth): string {
  if (health === 'healthy') return t('healthy')
  if (health === 'attention') return t('needsAttention')
  if (health === 'pending') return t('inProgress')
  return t('idle')
}
</script>
