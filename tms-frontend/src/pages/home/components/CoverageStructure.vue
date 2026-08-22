<template>
  <section class="hd-panel hd-coverage-panel" aria-labelledby="home-coverage-title">
    <header class="hd-panel__header">
      <div class="hd-coverage-header">
        <div class="hd-coverage-header__icon flex-center">
          <el-icon><PieChart /></el-icon>
        </div>
        <div>
          <h2 id="home-coverage-title">{{ t('coverageTitle') }}</h2>
          <p>{{ t('coverageSubtitle') }}</p>
        </div>
      </div>
    </header>

    <div class="hd-funnel">
      <div
        v-for="item in coverageRows"
        :key="item.key"
        class="hd-funnel-row"
        :data-tone="item.tone"
      >
        <div class="hd-funnel-row__bar-container">
          <div class="hd-funnel-row__shape" :style="{ width: `${item.width}%` }">
            <span class="hd-funnel-row__val">{{ item.value }}</span>
          </div>
        </div>
        <div class="hd-funnel-row__meta">
          <span class="hd-funnel-row__label">{{ item.label }}</span>
          <span class="hd-funnel-row__percent">{{ item.percent }}%</span>
        </div>
      </div>
    </div>

    <div class="hd-coverage-footer">
      <el-icon><InfoFilled /></el-icon>
      <span class="hd-coverage-note">{{ t('inactiveModules', { count: coverage.inactive }) }}</span>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { InfoFilled, PieChart } from '@element-plus/icons-vue'

import type { HomeCoverageSummary } from '../homeAnalytics'
import { useHomeCopy } from '../homeCopy'

const props = defineProps<{
  coverage: HomeCoverageSummary
}>()

const { t } = useHomeCopy()
const coverageRows = computed(() => {
  const denominator = Math.max(props.coverage.configured, 1)
  return [
    { key: 'configured', label: t('configuredModules'), value: props.coverage.configured, tone: 'teal', width: 100 },
    { key: 'active', label: t('activeModules'), value: props.coverage.active, tone: 'cyan', width: 84 },
    { key: 'healthy', label: t('healthyModules'), value: props.coverage.healthy, tone: 'emerald', width: 68 },
    { key: 'attention', label: t('attentionModules'), value: props.coverage.attention, tone: 'amber', width: 50 },
  ].map((item) => ({
    ...item,
    percent: Math.round((item.value / denominator) * 100),
  }))
})
</script>
