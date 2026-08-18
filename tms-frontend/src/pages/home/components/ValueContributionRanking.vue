<template>
  <section class="hd-panel hd-value-ranking-panel" aria-labelledby="home-value-ranking-title">
    <header class="hd-panel__header">
      <div class="hd-ranking-header">
        <div class="hd-ranking-header__icon flex-center">
          <el-icon><Trophy /></el-icon>
        </div>
        <div>
          <h2 id="home-value-ranking-title">{{ t('valueRankingTitle') }}</h2>
          <p>{{ t('valueRankingSubtitle') }}</p>
        </div>
      </div>
      <span class="hd-panel__range-badge">
        <el-icon><Clock /></el-icon>
        {{ t('baselineAsOf', { date: baselineAsOf }) }}
      </span>
    </header>

    <div v-if="rows.length" class="hd-value-ranking-list">
      <RouterLink
        v-for="(row, index) in rows"
        :key="row.id"
        :to="row.path"
        class="hd-value-ranking-row"
        :data-rank="index + 1"
      >
        <!-- Rank Badge -->
        <span class="hd-rank-badge" :class="`hd-rank-badge--${index < 3 ? index + 1 : 'default'}`">
          {{ index + 1 }}
        </span>

        <!-- Module Info -->
        <div class="hd-value-ranking-row__copy">
          <strong class="hd-value-ranking-row__name">{{ isEnglish ? row.labelEn : row.label }}</strong>
          <small class="hd-value-ranking-row__sub">{{ t('monthlyBaseline') }}</small>
        </div>

        <!-- Progress Track -->
        <div class="hd-value-ranking-row__bar-wrap">
          <div class="hd-value-ranking-row__bar">
            <div
              class="hd-value-ranking-row__fill"
              :style="{ width: `${Math.max((savedHours(row) / maxSavedHours) * 100, 4)}%` }"
            />
          </div>
        </div>

        <!-- Saved Hours Value -->
        <div class="hd-value-ranking-row__value">
          <strong>{{ formatHours(savedHours(row)) }}</strong>
          <small>{{ t('hoursPerMonthUnit') }}</small>
        </div>

        <!-- Share & Action Arrow -->
        <div class="hd-value-ranking-row__meta">
          <span class="hd-value-ranking-row__share">
            {{ formatRate(totalSavedHours > 0 ? savedHours(row) / totalSavedHours : null) }}
          </span>
          <el-icon class="hd-value-ranking-row__arrow"><ArrowRight /></el-icon>
        </div>
      </RouterLink>
    </div>

    <div v-else class="hd-empty-state hd-empty-state--compact">
      <div class="hd-empty-state__icon flex-center">
        <el-icon><InfoFilled /></el-icon>
      </div>
      <strong>{{ t('baselineUnavailableForFilter') }}</strong>
      <span>{{ t('baselineUnavailableHint') }}</span>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { RouterLink } from 'vue-router'
import { ArrowRight, Clock, InfoFilled, Trophy } from '@element-plus/icons-vue'

import { useHomeCopy } from '../homeCopy'
import type { HomeValueBaselineProject } from '../homeValueBaseline'

const props = defineProps<{
  rows: HomeValueBaselineProject[]
  totalSavedHours: number
  baselineAsOf: string
  formatHours: (hours: number) => string
  formatRate: (rate: number | null) => string
}>()

const { isEnglish, t } = useHomeCopy()
const maxSavedHours = computed(() => Math.max(...props.rows.map(savedHours), 1))

function savedHours(row: HomeValueBaselineProject): number {
  return row.monthlyManualHours - row.monthlyAutomatedHours
}
</script>
