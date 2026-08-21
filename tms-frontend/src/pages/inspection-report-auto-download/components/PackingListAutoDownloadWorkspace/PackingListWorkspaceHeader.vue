<template>
  <header class="pad-head">
    <div class="pad-head__left">
      <div class="pad-head__icon">
        <AppIcon name="download-cloud" />
      </div>
      <div class="pad-head__text">
        <h1>{{ text(entryTitle) }}</h1>
        <p>{{ text('按 PO、Excel 或报告日期批量下载验货报告 PDF。') }}</p>
      </div>
    </div>

    <div class="pad-head__right">
      <span class="pad-pill" :class="executorReady ? 'pad-pill--ok' : 'pad-pill--off'">
        <span class="pad-pill__dot" />
        {{ executorReady ? text('执行器就绪') : text('执行器未连接') }}
      </span>
      <span class="pad-tag"><AppIcon name="zap" /> {{ text('静默运行') }}</span>
      <slot name="actions" />
    </div>

  </header>
</template>

<script setup lang="ts">
import { useAppLanguage } from '../../../../shared/i18n/appLanguage'
import AppIcon from '../../../../shared/ui/AppIcon.vue'

defineProps<{
  entryTitle: string
  executorReady: boolean
}>()

const { text } = useAppLanguage()
</script>

<style scoped lang="scss">
.pad-head__left,
.pad-head__right {
  display: flex;
  align-items: center;
  min-width: 0;
}

.pad-head__left {
  flex: 1 1 auto;
  gap: 10px;
}

.pad-head__right {
  flex: 0 1 auto;
  flex-wrap: wrap;
  align-self: auto;
  justify-content: flex-end;
  gap: 10px;
}

.pad-head__icon {
  display: grid;
  flex: 0 0 auto;
  place-items: center;
  width: 42px;
  height: 42px;
  border-radius: 13px;
  color: #fff;
  background: linear-gradient(135deg, var(--teal), #14b8a6);
  box-shadow: 0 10px 24px rgba(13, 148, 136, .22);
}

.pad-head__icon :deep(svg) {
  width: 20px;
  height: 20px;
}

.pad-head__text {
  min-width: 0;
}

.pad-head h1 {
  margin: 0;
  color: var(--ink);
  font-size: 16px;
  font-weight: 800;
  line-height: 1.25;
  overflow-wrap: anywhere;
}

.pad-head p {
  margin: 3px 0 0;
  color: var(--muted);
  font-size: 12px;
  line-height: 1.45;
  overflow-wrap: anywhere;
}

.pad-pill {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-height: 0;
  padding: 7px 13px;
  border: 1px solid #fecaca;
  border-radius: 999px;
  color: #b91c1c;
  background: #fff7f7;
  font-size: 11px;
  font-weight: 800;
}

.pad-pill--ok {
  border-color: #b7d4d2;
  color: var(--teal-dark);
  background: var(--teal-soft);
}

.pad-pill__dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: currentColor;
}

.pad-tag {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-height: 0;
  padding: 7px 11px;
  border: 1px solid var(--line);
  border-radius: 999px;
  color: var(--muted);
  background: var(--surface);
  font-size: 11px;
  font-weight: 800;
}

.pad-tag :deep(svg) {
  width: 14px;
  height: 14px;
  color: var(--teal);
}

.pad-flow {
  grid-column: 1 / -1;
  display: grid;
  grid-template-columns: minmax(0, 1fr) 18px minmax(0, 1fr) 18px minmax(0, 1fr);
  align-items: stretch;
  gap: 8px;
  margin: 0 -24px;
  padding: 14px 24px 16px;
  border-top: 1px solid var(--line);
  background: var(--surface-muted);
}

.pad-flow__item {
  display: grid;
  grid-template-columns: 32px minmax(0, 1fr);
  gap: 10px;
  align-items: center;
  min-width: 0;
  padding: 8px 10px;
  border: 1px solid transparent;
  border-radius: 10px;
  color: var(--muted);
}

.pad-flow__item--source,
.pad-flow__item--active,
.pad-flow__item--ready {
  border-color: #cfe2e1;
  color: var(--teal-dark);
  background: var(--surface);
}

.pad-flow__item small,
.pad-flow__item strong,
.pad-flow__item div > span {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pad-flow__item small {
  color: var(--muted);
  font-size: 10px;
  font-weight: 750;
  letter-spacing: .05em;
}

.pad-flow__item strong {
  margin-top: 2px;
  color: var(--ink);
  font-size: 13px;
  font-weight: 800;
}

.pad-flow__item div > span {
  margin-top: 2px;
  color: var(--muted);
  font-size: 11px;
}

.pad-flow__index {
  display: grid;
  place-items: center;
  width: 32px;
  height: 32px;
  border-radius: 8px;
  color: var(--teal-dark);
  background: var(--teal-soft);
  font: 800 11px/1 ui-monospace, SFMono-Regular, Consolas, monospace;
}

.pad-flow__arrow {
  align-self: center;
  justify-self: center;
  color: #9aaca9;
}

@media (max-width: 900px) {
  .pad-head__right {
    justify-content: flex-start;
  }

  .pad-flow {
    grid-template-columns: minmax(0, 1fr);
  }

  .pad-flow__arrow {
    display: none;
  }
}

@media (max-width: 680px) {
  .pad-head__right {
    align-items: stretch;
    flex-direction: column;
  }

  .pad-flow {
    margin: 0 -16px;
    padding: 12px 16px 14px;
  }
}
</style>
