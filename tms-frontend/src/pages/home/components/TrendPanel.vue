<template>
  <section class="hd-panel hd-trend-panel" aria-labelledby="home-trend-title">
    <header class="hd-panel__header">
      <div class="hd-trend-panel__title-wrap">
        <div class="hd-trend-panel__icon flex-center">
          <el-icon><TrendCharts /></el-icon>
        </div>
        <div>
          <h2 id="home-trend-title">{{ t('trendTitle') }}</h2>
          <p class="hd-trend-panel__sub">{{ t('trendSubtitle') }}</p>
        </div>
      </div>
      <div class="hd-trend-panel__right">
        <div class="hd-chart-legend" aria-hidden="true">
          <span class="hd-legend-item hd-legend-item--total">
            <span class="hd-legend-bullet" />
            <span class="hd-legend-text">{{ t('totalExecutions') }}</span>
          </span>
          <span class="hd-legend-item hd-legend-item--success">
            <span class="hd-legend-bullet" />
            <span class="hd-legend-text">{{ t('successfulExecutions') }}</span>
          </span>
          <span class="hd-legend-item hd-legend-item--failed">
            <span class="hd-legend-bullet" />
            <span class="hd-legend-text">{{ t('failedExecutions') }}</span>
          </span>
        </div>
        <span class="hd-panel__range-badge">
          <el-icon><Calendar /></el-icon>
          {{ rangeLabel }}
        </span>
      </div>
    </header>

    <div v-if="hasData" class="hd-trend-chart-container">
      <div
        ref="chartWrapperRef"
        class="hd-trend-chart"
        @mousemove="handleChartMouseMove"
        @mouseleave="handleChartMouseLeave"
      >
        <svg
          viewBox="0 0 760 190"
          role="img"
          aria-labelledby="home-trend-svg-title home-trend-svg-description"
          class="hd-trend-svg"
        >
          <title id="home-trend-svg-title">{{ t('trendTitle') }}</title>
          <desc id="home-trend-svg-description">
            {{ t('sampleNotice', { count: totalCount }) }}
          </desc>
          <defs>
            <!-- Modern Area Gradient (Teal/Emerald) -->
            <linearGradient id="homeTrendGradient" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color="#0d9488" stop-opacity="0.32" />
              <stop offset="60%" stop-color="#0d9488" stop-opacity="0.08" />
              <stop offset="100%" stop-color="#0d9488" stop-opacity="0" />
            </linearGradient>

            <!-- Bar Gradient (Emerald) -->
            <linearGradient id="homeBarGradient" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color="#10b981" stop-opacity="0.9" />
              <stop offset="100%" stop-color="#059669" stop-opacity="0.6" />
            </linearGradient>

            <!-- Line Glow Filter -->
            <filter id="homeLineGlow" x="-20%" y="-20%" width="140%" height="140%">
              <feDropShadow dx="0" dy="3" stdDeviation="3" flood-color="#0d9488" flood-opacity="0.25" />
            </filter>
          </defs>

          <!-- Grid Lines & Y-Axis Labels -->
          <g class="hd-trend-grid">
            <g v-for="line in gridLines" :key="line.value">
              <line :x1="plot.left" :x2="plot.right" :y1="line.y" :y2="line.y" stroke-dasharray="3,3" />
              <text x="6" :y="line.y + 4" class="hd-axis-label">{{ line.value }}</text>
            </g>
          </g>

          <!-- Active Crosshair Tracker Vertical Line -->
          <g v-if="hoveredIndex !== null && activeCoordinate" class="hd-trend-crosshair">
            <line
              :x1="activeCoordinate.x"
              :x2="activeCoordinate.x"
              :y1="plot.top"
              :y2="plot.bottom"
              class="hd-crosshair-line"
            />
          </g>

          <!-- Success Bars (Rounded Gradient Columns) -->
          <g class="hd-trend-bars">
            <rect
              v-for="(bar, idx) in successBars"
              :key="bar.key"
              :x="bar.x"
              :y="bar.y"
              :width="bar.width"
              :height="bar.height"
              rx="4"
              fill="url(#homeBarGradient)"
              class="hd-trend-bar"
              :class="{ 'is-dimmed': hoveredIndex !== null && hoveredIndex !== idx }"
            />
          </g>

          <!-- Bar Value Labels -->
          <g class="hd-trend-values">
            <text
              v-for="bar in populatedBars"
              :key="`value-${bar.key}`"
              :x="bar.x + bar.width / 2"
              :y="Math.max(bar.y - 6, 12)"
              text-anchor="middle"
              class="hd-trend-val-text"
            >
              {{ bar.value }}
            </text>
          </g>

          <!-- Area Fill -->
          <path class="hd-trend-area" :d="areaPath" fill="url(#homeTrendGradient)" />

          <!-- Polyline Curve with Glow & Dynamic Drawing Animation -->
          <path
            :key="bucketsKey"
            class="hd-trend-line hd-trend-line--animated"
            :d="curvePath"
            filter="url(#homeLineGlow)"
          />

          <!-- Data Point Nodes -->
          <g class="hd-trend-points">
            <g
              v-for="(point, idx) in lineCoordinates"
              :key="point.key"
              class="hd-trend-point-group"
              :class="{ 'is-active': hoveredIndex === idx }"
            >
              <circle
                :cx="point.x"
                :cy="point.y"
                :r="hoveredIndex === idx ? 7 : 5"
                class="hd-trend-point-ring"
              />
              <circle
                :cx="point.x"
                :cy="point.y"
                :r="hoveredIndex === idx ? 4.5 : 3.5"
                class="hd-trend-point-dot"
              />
            </g>
          </g>

          <!-- Failure Warning Nodes (Clickable to jump to failed logs) -->
          <g class="hd-trend-failures">
            <RouterLink
              v-for="point in failureCoordinates"
              :key="point.key"
              to="/download-center"
              class="hd-trend-failure-link"
            >
              <circle :cx="point.x" :cy="point.y" r="6" class="hd-trend-fail-ring" />
              <circle :cx="point.x" :cy="point.y" r="3.5" class="hd-trend-fail-dot" />
            </RouterLink>
          </g>

          <!-- X-Axis Labels -->
          <g class="hd-trend-labels">
            <text
              v-for="(label, idx) in xLabels"
              :key="label.key"
              :x="label.x"
              :y="plot.bottom + 22"
              text-anchor="middle"
              class="hd-x-label"
              :class="{ 'is-active': hoveredIndex === idx }"
            >
              {{ label.label }}
            </text>
          </g>
        </svg>

        <!-- Floating Glassmorphism Tooltip Card -->
        <div
          v-if="hoveredBucket && tooltipPos"
          class="hd-trend-tooltip"
          :style="{
            left: `${tooltipPos.x}px`,
            top: `${tooltipPos.y}px`,
          }"
        >
          <div class="hd-trend-tooltip__header">
            <el-icon><Calendar /></el-icon>
            <strong>{{ hoveredBucket.label }}</strong>
          </div>
          <div class="hd-trend-tooltip__body">
            <div class="hd-trend-tooltip__row">
              <span class="hd-tooltip-dot hd-tooltip-dot--total" />
              <span class="hd-tooltip-label">{{ t('totalExecutions') }}</span>
              <strong class="hd-tooltip-val">{{ hoveredBucket.total }}</strong>
            </div>
            <div class="hd-trend-tooltip__row">
              <span class="hd-tooltip-dot hd-tooltip-dot--success" />
              <span class="hd-tooltip-label">{{ t('successfulExecutions') }}</span>
              <strong class="hd-tooltip-val hd-tooltip-val--success">{{ hoveredBucket.success }}</strong>
            </div>
            <div v-if="hoveredBucket.failed > 0" class="hd-trend-tooltip__row">
              <span class="hd-tooltip-dot hd-tooltip-dot--failed" />
              <span class="hd-tooltip-label">{{ t('failedExecutions') }}</span>
              <strong class="hd-tooltip-val hd-tooltip-val--failed">{{ hoveredBucket.failed }}</strong>
            </div>
            <div class="hd-trend-tooltip__rate">
              <span>{{ t('successRate') }}</span>
              <strong>{{ calculateRate(hoveredBucket.success, hoveredBucket.total) }}</strong>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- Empty State -->
    <div v-else class="hd-empty-state">
      <div class="hd-empty-state__icon flex-center">
        <el-icon><DataAnalysis /></el-icon>
      </div>
      <strong>{{ t('noRecords') }}</strong>
      <span>{{ t('adjustFilters') }}</span>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { RouterLink } from 'vue-router'
import { Calendar, DataAnalysis, TrendCharts } from '@element-plus/icons-vue'

import type { HomeTrendBucket } from '../homeAnalytics'
import { useHomeCopy } from '../homeCopy'

const props = defineProps<{
  buckets: HomeTrendBucket[]
  rangeLabel: string
}>()

const { t } = useHomeCopy()
const chartWrapperRef = ref<HTMLElement | null>(null)
const hoveredIndex = ref<number | null>(null)
const tooltipPos = ref<{ x: number; y: number } | null>(null)

const plot = { left: 42, right: 742, top: 18, bottom: 148 }
const plotWidth = plot.right - plot.left
const plotHeight = plot.bottom - plot.top

const totalCount = computed(() => props.buckets.reduce((total, bucket) => total + bucket.total, 0))
const hasData = computed(() => totalCount.value > 0)
const maxValue = computed(() => Math.max(...props.buckets.map((bucket) => bucket.total), 1))
const slotWidth = computed(() => plotWidth / Math.max(props.buckets.length, 1))
const bucketsKey = computed(() => `${props.rangeLabel}-${props.buckets.length}-${totalCount.value}`)

const gridLines = computed(() => Array.from({ length: 4 }, (_, index) => {
  const ratio = index / 3
  return {
    value: Math.round(maxValue.value * (1 - ratio)),
    y: plot.top + ratio * plotHeight,
  }
}))

const lineCoordinates = computed(() => props.buckets.map((bucket, index) => ({
  key: bucket.key,
  x: plot.left + slotWidth.value * index + slotWidth.value / 2,
  y: plot.bottom - (bucket.total / maxValue.value) * plotHeight,
})))

const activeCoordinate = computed(() => {
  if (hoveredIndex.value === null) return null
  return lineCoordinates.value[hoveredIndex.value] || null
})

const hoveredBucket = computed(() => {
  if (hoveredIndex.value === null) return null
  return props.buckets[hoveredIndex.value] || null
})

const curvePath = computed(() => {
  const points = lineCoordinates.value
  if (!points.length) return ''
  if (points.length === 1) return `M ${points[0]?.x} ${points[0]?.y}`

  let path = `M ${points[0]?.x} ${points[0]?.y}`
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[i]
    const p1 = points[i + 1]
    if (!p0 || !p1) continue
    const cx = (p0.x + p1.x) / 2
    path += ` C ${cx} ${p0.y}, ${cx} ${p1.y}, ${p1.x} ${p1.y}`
  }
  return path
})

const areaPath = computed(() => {
  const points = lineCoordinates.value
  if (!points.length) return ''
  const first = points[0]
  const last = points.at(-1)
  if (!first || !last) return ''

  return `${curvePath.value} L ${last.x} ${plot.bottom} L ${first.x} ${plot.bottom} Z`
})

const successBars = computed(() => props.buckets.map((bucket, index) => {
  const height = (bucket.success / maxValue.value) * plotHeight
  const width = Math.min(slotWidth.value * 0.38, 24)
  return {
    key: bucket.key,
    value: bucket.success,
    width,
    height: Math.max(height, 3),
    x: plot.left + slotWidth.value * index + (slotWidth.value - width) / 2,
    y: plot.bottom - height,
  }
}))

const populatedBars = computed(() => successBars.value.filter((bar) => bar.value > 0))

const failureCoordinates = computed(() => props.buckets
  .map((bucket, index) => ({
    key: bucket.key,
    failed: bucket.failed,
    x: plot.left + slotWidth.value * index + slotWidth.value / 2,
    y: plot.bottom - (bucket.total / maxValue.value) * plotHeight - 12,
  }))
  .filter((point) => point.failed > 0))

const xLabels = computed(() => props.buckets.map((bucket, index) => ({
  key: bucket.key,
  label: bucket.label,
  x: plot.left + slotWidth.value * index + slotWidth.value / 2,
})))

function calculateRate(success: number, total: number): string {
  if (total <= 0) return '--'
  return `${Math.round((success / total) * 100)}%`
}

function handleChartMouseMove(e: MouseEvent) {
  if (!chartWrapperRef.value || props.buckets.length === 0) return
  const rect = chartWrapperRef.value.getBoundingClientRect()
  const mouseX = e.clientX - rect.left
  const ratio = mouseX / rect.width
  const svgX = ratio * 760

  // Find closest slot
  const relativeX = svgX - plot.left
  const index = Math.floor(relativeX / slotWidth.value)
  const clampedIndex = Math.max(0, Math.min(index, props.buckets.length - 1))

  hoveredIndex.value = clampedIndex

  // Position tooltip relative to wrapper
  const point = lineCoordinates.value[clampedIndex]
  if (point) {
    const tooltipX = (point.x / 760) * rect.width
    const tooltipY = (point.y / 190) * rect.height
    tooltipPos.value = {
      x: Math.min(Math.max(tooltipX, 80), rect.width - 80),
      y: Math.max(tooltipY - 10, 20),
    }
  }
}

function handleChartMouseLeave() {
  hoveredIndex.value = null
  tooltipPos.value = null
}
</script>
