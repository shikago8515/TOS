<template>
  <section class="pad-task-summary">
    <div class="pad-task-summary__head">
      <span><AppIcon name="activity" /></span>
      <strong>{{ text('本次任务') }}</strong>
    </div>

    <div class="pad-task-summary__body">
      <div>
        <strong>{{ text(sourceReadiness) }}</strong>
        <ul>
          <li><AppIcon name="check-square" />{{ saveDirectory ? text('保存目录已设置') : text('请先设置保存目录') }}</li>
          <li><AppIcon name="check-square" />{{ text(runButtonText) }}</li>
        </ul>
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
import { useAppLanguage } from '../../../../shared/i18n/appLanguage'
import AppIcon from '../../../../shared/ui/AppIcon.vue'

defineProps<{
  runButtonText: string
  saveDirectory: string
  sourceReadiness: string
}>()

const { text } = useAppLanguage()
</script>

<style scoped>
.pad-task-summary {
  min-height: 112px;
  padding: 12px;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: var(--surface);
  box-shadow: 0 1px 2px rgba(0, 0, 0, .04);
}

.pad-task-summary__head {
  display: flex;
  align-items: center;
  gap: 10px;
}

.pad-task-summary__head > span {
  display: grid;
  width: 26px;
  height: 26px;
  place-items: center;
  border-radius: 7px;
  color: var(--teal);
  background: var(--teal-soft);
}

.pad-task-summary__head strong {
  color: var(--ink);
  font-size: 13px;
  font-weight: 800;
}

.pad-task-summary__body {
  margin-top: 6px;
}

.pad-task-summary__body > div > strong {
  display: block;
  color: var(--ink);
  font-size: 15px;
  font-weight: 800;
}

.pad-task-summary ul {
  display: grid;
  gap: 4px;
  margin: 6px 0 0;
  padding: 0;
  color: var(--muted);
  font-size: 11px;
  list-style: none;
}

.pad-task-summary li {
  display: flex;
  align-items: center;
  gap: 8px;
}

.pad-task-summary li svg {
  color: #8ca0b6;
}

</style>
