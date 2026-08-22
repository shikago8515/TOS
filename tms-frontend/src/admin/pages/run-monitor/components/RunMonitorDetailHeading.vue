<template>
  <header class="run-monitor-detail-heading" :data-tone="tone">
    <div class="run-monitor-detail-heading__identity">
      <span v-if="$slots.icon" class="run-monitor-detail-heading__icon" aria-hidden="true">
        <slot name="icon" />
      </span>
      <div class="run-monitor-detail-heading__copy">
        <small v-if="eyebrow">{{ eyebrow }}</small>
        <h2>{{ title }}</h2>
        <p v-if="description">{{ description }}</p>
      </div>
    </div>
    <div v-if="$slots.actions" class="run-monitor-detail-heading__actions">
      <slot name="actions" />
    </div>
  </header>
</template>

<script setup lang="ts">
withDefaults(defineProps<{
  title: string
  eyebrow?: string
  description?: string
  tone?: 'primary' | 'danger' | 'warning' | 'success' | 'info'
}>(), {
  eyebrow: '',
  description: '',
  tone: 'primary',
})
</script>

<style scoped>
.run-monitor-detail-heading {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-4);
  min-width: 0;
  padding-bottom: var(--space-4);
  border-bottom: 1px solid var(--color-border);
}

.run-monitor-detail-heading__identity {
  display: flex;
  align-items: flex-start;
  gap: var(--space-3);
  min-width: 0;
}

.run-monitor-detail-heading__icon {
  display: grid;
  flex: 0 0 32px;
  width: 32px;
  height: 32px;
  place-items: center;
  border-radius: 9px;
  background: linear-gradient(135deg, var(--color-primary) 0%, var(--color-primary-strong) 100%);
  color: #fff;
  box-shadow: 0 6px 14px rgba(15, 118, 110, 0.22);
  font-size: 16px;
}

.run-monitor-detail-heading[data-tone="danger"] .run-monitor-detail-heading__icon {
  background: linear-gradient(135deg, var(--color-danger) 0%, #b91c1c 100%);
  box-shadow: 0 6px 14px rgba(220, 38, 38, 0.22);
}

.run-monitor-detail-heading[data-tone="warning"] .run-monitor-detail-heading__icon {
  background: linear-gradient(135deg, var(--color-warning) 0%, #92400e 100%);
  box-shadow: 0 6px 14px rgba(180, 83, 9, 0.22);
}

.run-monitor-detail-heading[data-tone="success"] .run-monitor-detail-heading__icon {
  background: linear-gradient(135deg, var(--color-success) 0%, #15803d 100%);
  box-shadow: 0 6px 14px rgba(22, 163, 74, 0.22);
}

.run-monitor-detail-heading[data-tone="info"] .run-monitor-detail-heading__icon {
  background: linear-gradient(135deg, #2563eb 0%, #1d4ed8 100%);
  box-shadow: 0 6px 14px rgba(37, 99, 235, 0.22);
}

.run-monitor-detail-heading__copy { min-width: 0; }

.run-monitor-detail-heading__copy small {
  display: block;
  margin-bottom: 2px;
  color: var(--color-primary);
  font-size: 10px;
  font-weight: 750;
  letter-spacing: 0.06em;
  text-transform: uppercase;
}

.run-monitor-detail-heading__copy h2 {
  margin: 0;
  color: var(--color-text);
  font-size: 16px;
  font-weight: 760;
  letter-spacing: -0.01em;
  line-height: 1.35;
}

.run-monitor-detail-heading__copy p {
  max-width: 620px;
  margin: 5px 0 0;
  color: var(--color-muted);
  font-size: 11.5px;
  line-height: 1.6;
}

.run-monitor-detail-heading__actions {
  display: flex;
  flex: 0 0 auto;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: var(--space-2);
}

@media (max-width: 640px) {
  .run-monitor-detail-heading { flex-direction: column; gap: var(--space-3); }
  .run-monitor-detail-heading__actions { width: 100%; justify-content: flex-start; }
}
</style>
