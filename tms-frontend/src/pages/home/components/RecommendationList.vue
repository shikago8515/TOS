<template>
  <section class="hd-panel hd-recommendations-panel" aria-labelledby="home-recommendations-title">
    <header class="hd-panel__header">
      <div class="hd-recommendations-header">
        <div class="hd-recommendations-header__icon flex-center">
          <el-icon><Opportunity /></el-icon>
        </div>
        <div>
          <h2 id="home-recommendations-title">{{ t('recommendationsTitle') }}</h2>
          <p>{{ t('recommendationsSubtitle') }}</p>
        </div>
      </div>
    </header>

    <div class="hd-recommendation-list">
      <article
        v-for="insight in insights"
        :key="insight.key"
        class="hd-recommendation"
        :data-tone="recommendationTone(insight.kind)"
      >
        <div class="hd-recommendation__icon-wrap flex-center" aria-hidden="true">
          <el-icon><component :is="recommendationIcon(insight.kind)" /></el-icon>
        </div>
        <div class="hd-recommendation__copy">
          <strong class="hd-recommendation__title">{{ recommendationTitle(insight) }}</strong>
          <span class="hd-recommendation__detail">{{ recommendationDetail(insight) }}</span>
        </div>
        <RouterLink v-if="insight.path" :to="insight.path" class="hd-recommendation__action">
          <span>{{ t('viewDetails') }}</span>
          <el-icon><ArrowRight /></el-icon>
        </RouterLink>
        <span v-else-if="insight.kind === 'baseline'" class="hd-recommendation__tag">
          {{ t('configureData') }}
        </span>
      </article>
    </div>
  </section>
</template>

<script setup lang="ts">
import { RouterLink } from 'vue-router'
import {
  ArrowRight,
  CircleCheckFilled,
  Clock,
  DataAnalysis,
  Opportunity,
  Setting,
  WarningFilled,
} from '@element-plus/icons-vue'

import type { HomeRecommendationInsight, HomeRecommendationKind } from '../homeAnalytics'
import { useHomeCopy } from '../homeCopy'

defineProps<{
  insights: HomeRecommendationInsight[]
}>()

const { t } = useHomeCopy()

function recommendationTitle(insight: HomeRecommendationInsight): string {
  if (insight.kind === 'empty') return t('recommendationEmptyTitle')
  if (insight.kind === 'failure') return t('recommendationFailureTitle', { module: insight.moduleLabel || '--' })
  if (insight.kind === 'healthy') return t('recommendationHealthyTitle')
  if (insight.kind === 'pending') return t('recommendationPendingTitle')
  if (insight.kind === 'coverage') return t('recommendationCoverageTitle')
  return t('recommendationBaselineTitle')
}

function recommendationDetail(insight: HomeRecommendationInsight): string {
  if (insight.kind === 'empty') return t('recommendationEmptyDetail')
  if (insight.kind === 'failure') return t('recommendationFailureDetail', { count: insight.count || 0 })
  if (insight.kind === 'healthy') return t('recommendationHealthyDetail', { count: insight.count || 0 })
  if (insight.kind === 'pending') return t('recommendationPendingDetail', { count: insight.count || 0 })
  if (insight.kind === 'coverage') return t('recommendationCoverageDetail', { count: insight.count || 0 })
  return t('recommendationBaselineDetail')
}

function recommendationTone(kind: HomeRecommendationKind): string {
  if (kind === 'failure') return 'danger'
  if (kind === 'healthy') return 'success'
  if (kind === 'pending') return 'warning'
  if (kind === 'baseline') return 'cyan'
  return 'teal'
}

function recommendationIcon(kind: HomeRecommendationKind) {
  if (kind === 'failure') return WarningFilled
  if (kind === 'healthy') return CircleCheckFilled
  if (kind === 'pending') return Clock
  if (kind === 'baseline') return Setting
  return DataAnalysis
}
</script>
