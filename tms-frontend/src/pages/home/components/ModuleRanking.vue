<template>
  <section class="hd-panel hd-ranking-panel" aria-labelledby="home-ranking-title">
    <header class="hd-panel__header">
      <div>
        <h2 id="home-ranking-title">{{ t('rankingTitle') }}</h2>
      </div>
    </header>

    <div v-if="rows.length" class="hd-ranking-list">
      <div class="hd-ranking-table-head" aria-hidden="true">
        <span>{{ t('module') }}</span>
        <span>{{ t('executionCount') }}</span>
        <span>{{ t('successRate') }}</span>
        <span>{{ t('healthStatus') }}</span>
      </div>
      <RouterLink
        v-for="(row, index) in rows"
        :key="row.moduleId"
        :to="row.path"
        class="hd-ranking-row"
      >
        <span class="hd-ranking-row__position">{{ index + 1 }}</span>
        <span class="hd-ranking-row__name">
          <strong>{{ row.moduleLabel }}</strong>
          <small>{{ row.personLabel }}</small>
        </span>
        <span class="hd-ranking-row__bar" aria-hidden="true">
          <i :style="{ width: `${Math.max((row.total / maxTotal) * 100, 4)}%` }" />
        </span>
        <span class="hd-ranking-row__count"><strong>{{ row.total }}</strong> {{ t('runsUnit') }}</span>
        <span class="hd-ranking-row__rate">{{ formatRate(row.successRate) }}</span>
        <span class="hd-health" :data-health="row.health">
          <i aria-hidden="true" />{{ healthLabel(row.health) }}
        </span>
      </RouterLink>
    </div>
    <div v-else class="hd-empty-state hd-empty-state--compact">
      <strong>{{ t('noRecords') }}</strong>
      <span>{{ t('adjustFilters') }}</span>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { RouterLink } from 'vue-router'

import type { HomeModuleHealth, HomeModulePerformanceRow } from '../homeAnalytics'
import { useHomeCopy } from '../homeCopy'

const props = defineProps<{
  rows: HomeModulePerformanceRow[]
  formatRate: (rate: number | null) => string
}>()

const { t } = useHomeCopy()
const maxTotal = computed(() => Math.max(...props.rows.map((row) => row.total), 1))

function healthLabel(health: HomeModuleHealth): string {
  if (health === 'healthy') return t('healthy')
  if (health === 'attention') return t('needsAttention')
  if (health === 'pending') return t('inProgress')
  return t('idle')
}
</script>
