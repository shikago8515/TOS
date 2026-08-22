<template>
  <aside class="decision-rail" aria-label="问题分类">
    <div class="decision-rail__header">
      <small>问题分类视角</small>
    </div>
    <nav class="decision-rail__nav">
      <button
        type="button"
        class="decision-card decision-card--business"
        :class="{ 'is-active': activeLane === 'business' }"
        :aria-current="activeLane === 'business' ? 'page' : undefined"
        @click="emit('select', 'business')"
      >
        <span class="decision-card__icon"><ElIcon><Files /></ElIcon></span>
        <span class="decision-card__copy">
          <span class="decision-card__text-row">
            <strong>业务数据问题</strong>
            <b class="decision-card__badge">{{ businessCount }}</b>
          </span>
          <small class="decision-card__desc">表单/文件/参数异常</small>
        </span>
        <ElIcon class="decision-card__arrow"><ArrowRight /></ElIcon>
      </button>

      <button
        type="button"
        class="decision-card decision-card--source"
        :class="{ 'is-active': activeLane === 'source' }"
        :aria-current="activeLane === 'source' ? 'page' : undefined"
        @click="emit('select', 'source')"
      >
        <span class="decision-card__icon"><ElIcon><DocumentChecked /></ElIcon></span>
        <span class="decision-card__copy">
          <span class="decision-card__text-row">
            <strong>源码问题</strong>
            <b class="decision-card__badge">{{ sourceCount }}</b>
          </span>
          <small class="decision-card__desc">代码逻辑/执行缺陷</small>
        </span>
        <ElIcon class="decision-card__arrow"><ArrowRight /></ElIcon>
      </button>
    </nav>
  </aside>
</template>

<script setup lang="ts">
import { ArrowRight, DocumentChecked, Files } from '@element-plus/icons-vue'
import { ElIcon } from 'element-plus'

import type { MonitorLane } from '../runMonitorWorkbenchModel'

defineProps<{ activeLane: MonitorLane; businessCount: number; sourceCount: number }>()
const emit = defineEmits<{ select: [lane: MonitorLane] }>()
</script>

<style scoped>
.decision-rail {
  display: flex;
  flex-direction: column;
  min-width: 0;
  padding: 12px 10px;
  border-left: 1px solid var(--monitor-border);
  background: var(--monitor-sidebar);
}

.decision-rail__header {
  padding: 4px 6px 8px;
}

.decision-rail__header small {
  color: var(--monitor-muted);
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.02em;
  text-transform: uppercase;
}

.decision-rail__nav {
  display: grid;
  gap: 8px;
}

.decision-card {
  position: relative;
  display: grid;
  width: 100%;
  min-height: 56px;
  grid-template-columns: 34px minmax(0, 1fr) 14px;
  align-items: center;
  gap: 10px;
  padding: 10px;
  border: 1px solid var(--monitor-border);
  border-radius: 10px;
  background: var(--monitor-surface);
  color: inherit;
  cursor: pointer;
  font-family: inherit;
  text-align: left;
  transition: all 0.18s cubic-bezier(0.16, 1, 0.3, 1);
}

.decision-card:hover {
  border-color: var(--monitor-border-strong);
  background: var(--monitor-fill);
  transform: translateY(-1px);
}

.decision-card:focus-visible {
  outline: 2px solid var(--monitor-accent);
  outline-offset: 2px;
}

.decision-card.is-active {
  border-color: var(--lane-color);
  background: color-mix(in srgb, var(--lane-color) 8%, var(--monitor-surface));
  box-shadow: 0 4px 12px color-mix(in srgb, var(--lane-color) 12%, transparent);
}

.decision-card--business { --lane-color: var(--monitor-business); }
.decision-card--source { --lane-color: var(--monitor-source); }

.decision-card__icon {
  display: grid;
  width: 34px;
  height: 34px;
  place-items: center;
  border-radius: 8px;
  background: color-mix(in srgb, var(--lane-color) 12%, transparent);
  color: var(--lane-color);
  font-size: 16px;
  transition: transform 0.18s ease;
}

.decision-card:hover .decision-card__icon,
.decision-card.is-active .decision-card__icon {
  transform: scale(1.05);
}

.decision-card__copy {
  display: flex;
  flex-direction: column;
  min-width: 0;
  gap: 2px;
}

.decision-card__text-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.decision-card__text-row strong {
  color: var(--monitor-text);
  font-size: 13px;
  font-weight: 700;
  line-height: 18px;
}

.decision-card__badge {
  min-width: 20px;
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--monitor-fill);
  color: var(--monitor-text-secondary);
  font-size: 11px;
  font-weight: 700;
  line-height: 16px;
  text-align: center;
  font-variant-numeric: tabular-nums;
  transition: all 0.18s ease;
}

.decision-card.is-active .decision-card__badge {
  background: var(--lane-color);
  color: #ffffff;
}

.decision-card__desc {
  overflow: hidden;
  color: var(--monitor-muted);
  font-size: 10px;
  line-height: 14px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.decision-card__arrow {
  align-self: center;
  color: var(--monitor-muted);
  font-size: 13px;
  transition: transform 0.18s ease, color 0.18s ease;
}

.decision-card:hover .decision-card__arrow,
.decision-card.is-active .decision-card__arrow {
  color: var(--lane-color);
  transform: translateX(2px);
}

@media (prefers-reduced-motion: reduce) {
  .decision-card,
  .decision-card__icon,
  .decision-card__arrow {
    transition: none;
  }
}
</style>
