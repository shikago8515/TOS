<template>
  <section class="hd-panel hd-team-panel" aria-labelledby="home-team-title">
    <header class="hd-panel__header">
      <div class="hd-team-header">
        <div class="hd-team-header__icon flex-center">
          <el-icon><UserFilled /></el-icon>
        </div>
        <div>
          <h2 id="home-team-title">{{ t('teamTitle') }}</h2>
          <p>{{ t('teamSubtitle') }}</p>
        </div>
      </div>
      <span class="hd-panel__range-badge">
        <strong>{{ activeCount }}</strong> / {{ people.length }} {{ isEnglish ? 'Active' : '活跃' }}
      </span>
    </header>

    <div class="hd-team-table" role="table">
      <div class="hd-team-table__head" role="row">
        <span role="columnheader">{{ t('owner') }}</span>
        <span role="columnheader">{{ t('activeDays') }}</span>
        <span role="columnheader">{{ t('executionCount') }}</span>
        <span role="columnheader">{{ t('successRate') }}</span>
      </div>

      <div class="hd-team-table__body">
        <RouterLink
          v-for="person in people"
          :key="person.id"
          :to="person.latest?.path || person.path"
          class="hd-team-row"
          :class="{ 'is-idle': person.total === 0 }"
          :data-owner="person.id"
          role="row"
        >
          <!-- Owner Avatar & Label -->
          <div class="hd-team-person" role="cell">
            <div class="hd-team-person__avatar" :data-owner="person.id">
              {{ person.initial }}
            </div>
            <div class="hd-team-person__meta">
              <strong>{{ person.name }}</strong>
            </div>
          </div>

          <!-- Active Days -->
          <div class="hd-team-cell hd-team-cell--days" role="cell">
            <span class="hd-team-num">{{ person.activeDays }}</span>
          </div>

          <!-- Executions -->
          <div class="hd-team-cell hd-team-cell--runs" role="cell">
            <span class="hd-team-num">{{ person.total }}</span>
          </div>

          <!-- Success Rate -->
          <div class="hd-team-rate" role="cell">
            <div
              class="hd-team-rate__track"
              role="progressbar"
              :aria-valuenow="person.successRate === null ? 0 : Math.round(person.successRate * 100)"
              aria-valuemin="0"
              aria-valuemax="100"
            >
              <div
                class="hd-team-rate__fill"
                :style="{ width: `${person.successRate === null ? 0 : person.successRate * 100}%` }"
              />
            </div>
            <span class="hd-team-rate__text">{{ formatRate(person.successRate) }}</span>
          </div>
        </RouterLink>
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
import { RouterLink } from 'vue-router'
import { UserFilled } from '@element-plus/icons-vue'

import type { HomePersonPerformanceRow } from '../homeAnalytics'
import { useHomeCopy } from '../homeCopy'

defineProps<{
  people: HomePersonPerformanceRow[]
  activeCount: number
  formatRate: (rate: number | null) => string
}>()

const { isEnglish, t } = useHomeCopy()
</script>
