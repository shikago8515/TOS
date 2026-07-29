<template>
  <div class="pad-section-label">
    <span>{{ index }}</span>
    <div>
      <strong>{{ text(title) }}</strong>
      <small v-if="description">{{ text(description) }}</small>
    </div>
  </div>
</template>

<script setup lang="ts">
import { useAppLanguage } from '../../../../shared/i18n/appLanguage'

defineProps<{
  description: string
  index: string
  title: string
}>()

const { text } = useAppLanguage()
</script>

<style scoped>
.pad-section-label {
  display: grid;
  grid-template-columns: 30px minmax(0, 1fr);
  gap: 10px;
  align-items: center;
}

.pad-section-label > span {
  display: grid;
  place-items: center;
  width: 30px;
  height: 28px;
  border-radius: 6px;
  color: var(--teal-dark);
  background: var(--teal-soft);
  font: 800 10px/1 ui-monospace, SFMono-Regular, Consolas, monospace;
}

.pad-section-label strong,
.pad-section-label small {
  display: block;
}

.pad-section-label strong {
  color: var(--ink);
  font-size: 13px;
  font-weight: 800;
}

.pad-section-label small {
  margin-top: 2px;
  color: var(--muted);
  font-size: 11px;
}
</style>
