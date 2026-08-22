<template>
  <section class="run-monitor-detail-section" :class="{ 'is-compact': compact }" :data-tone="tone">
    <header class="run-monitor-detail-section__header">
      <div class="run-monitor-detail-section__title">
        <span v-if="$slots.icon" class="run-monitor-detail-section__icon" aria-hidden="true">
          <slot name="icon" />
        </span>
        <div>
          <h3>{{ title }}</h3>
          <p v-if="description">{{ description }}</p>
        </div>
      </div>
      <div v-if="count !== undefined || $slots.actions" class="run-monitor-detail-section__meta">
        <span v-if="count !== undefined" class="run-monitor-detail-section__count">{{ count }}</span>
        <slot name="actions" />
      </div>
    </header>
    <div class="run-monitor-detail-section__body">
      <slot />
    </div>
  </section>
</template>

<script setup lang="ts">
withDefaults(defineProps<{
  title: string
  description?: string
  count?: string | number
  compact?: boolean
  tone?: 'primary' | 'danger' | 'warning' | 'neutral'
}>(), {
  description: '',
  compact: false,
  tone: 'neutral',
})
</script>

<style scoped>
.run-monitor-detail-section {
  overflow: hidden;
  min-width: 0;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-lg);
  background: var(--color-surface);
}

.run-monitor-detail-section__header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-4);
  min-height: 0;
  padding: var(--space-3) var(--space-4);
  border-bottom: 1px solid var(--color-border);
  background: var(--color-surface-muted);
}

.run-monitor-detail-section[data-tone="primary"] .run-monitor-detail-section__title h3 { color: var(--color-primary); }
.run-monitor-detail-section[data-tone="danger"] .run-monitor-detail-section__title h3 { color: var(--color-danger); }
.run-monitor-detail-section[data-tone="warning"] .run-monitor-detail-section__title h3 { color: var(--color-warning); }

.run-monitor-detail-section__title {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-width: 0;
}

.run-monitor-detail-section__icon {
  display: grid;
  flex: 0 0 24px;
  width: 24px;
  height: 24px;
  place-items: center;
  border-radius: 7px;
  background: linear-gradient(135deg, var(--color-primary) 0%, var(--color-primary-strong) 100%);
  color: #fff;
  font-size: 14px;
}

.run-monitor-detail-section[data-tone="danger"] .run-monitor-detail-section__icon {
  background: linear-gradient(135deg, var(--color-danger) 0%, #b91c1c 100%);
}

.run-monitor-detail-section[data-tone="warning"] .run-monitor-detail-section__icon {
  background: linear-gradient(135deg, var(--color-warning) 0%, #92400e 100%);
}

.run-monitor-detail-section__title h3 {
  margin: 0;
  color: var(--color-text);
  font-size: 13px;
  font-weight: 750;
  line-height: 1.35;
}

.run-monitor-detail-section__title p {
  margin: 2px 0 0;
  color: var(--color-muted);
  font-size: 11px;
  line-height: 1.45;
}

.run-monitor-detail-section__meta {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  gap: var(--space-2);
}

.run-monitor-detail-section__count {
  min-width: 22px;
  padding: 2px 8px;
  border-radius: 999px;
  background: var(--color-primary-soft);
  color: var(--color-primary);
  font-size: 11px;
  font-weight: 750;
  text-align: center;
}

.run-monitor-detail-section__body { padding: var(--space-4); }
</style>
