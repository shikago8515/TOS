<template>
  <button ref="triggerRef" class="run-history-trigger" type="button" @click="openDrawer">
    <span class="run-history-trigger__icon">
      <AppIcon :name="triggerIcon" />
    </span>
    <span class="run-history-trigger__text">
      <b>{{ triggerTitle }}</b>
      <small>{{ triggerSummary }}</small>
    </span>
    <AppIcon name="chevron-right" />
  </button>

  <Teleport to="body">
    <transition name="run-history-fade">
      <div v-if="open" class="run-history-overlay" @click="closeDrawer" />
    </transition>

    <transition name="run-history-slide">
      <aside
        v-if="open"
        class="run-history-drawer"
        :style="drawerThemeStyle"
        role="dialog"
        aria-modal="true"
        :aria-label="ariaLabel || title"
      >
        <header class="run-history-drawer__head">
          <div>
            <p>{{ eyebrow }}</p>
            <h2>{{ title }}</h2>
            <span>{{ subtitle }}</span>
          </div>
          <button class="run-history-icon-btn" type="button" @click="closeDrawer">
            <AppIcon name="x" />
          </button>
        </header>

        <slot name="toolbar" />
        <slot />
      </aside>
    </transition>
  </Teleport>
</template>

<script setup lang="ts">
defineOptions({ name: 'DownloadCenterHistoryDrawerShell' })

import { onBeforeUnmount, onDeactivated, ref } from 'vue'
import AppIcon from '../../../shared/ui/AppIcon.vue'

const props = withDefaults(defineProps<{
  open: boolean
  triggerTitle: string
  triggerSummary: string
  eyebrow: string
  title: string
  subtitle: string
  ariaLabel?: string
  triggerIcon?: string
}>(), {
  ariaLabel: '',
  triggerIcon: 'database',
})

const emit = defineEmits<{
  open: []
  close: []
}>()

const triggerRef = ref<HTMLElement | null>(null)
const drawerThemeStyle = ref<Record<string, string>>({})

onDeactivated(() => emit('close'))
onBeforeUnmount(() => emit('close'))

function openDrawer(): void {
  syncDrawerTheme()
  emit('open')
}

function closeDrawer(): void {
  emit('close')
}

function syncDrawerTheme(): void {
  const element = triggerRef.value
  if (!element) return
  const style = window.getComputedStyle(element)
  const themeVars = ['--a', '--a2', '--ag', '--br', '--mu', '--ink', '--em', '--red', '--sh', '--r']
  drawerThemeStyle.value = themeVars.reduce<Record<string, string>>((theme, key) => {
    const value = style.getPropertyValue(key).trim()
    if (value) theme[key] = value
    return theme
  }, {})
}
</script>

<style>
.run-history-trigger,
.run-history-drawer {
  --history-accent: var(--a, #0ea5e9);
  --history-accent-strong: var(--ag, #0284c7);
  --history-soft: var(--a2, #e0f2fe);
  --history-border: var(--br, #e2e8f0);
  --history-muted: var(--mu, #7c8db5);
  --history-ink: var(--ink, #1e293b);
  --history-success: var(--em, #059669);
  --history-danger: var(--red, #dc2626);
  --history-radius: min(var(--r, 12px), 12px);
  --history-shadow: var(--sh, 0 2px 12px rgba(0,0,0,.04));
}
.run-history-trigger {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  max-width: 100%;
  min-height: 38px;
  padding: 6px 11px 6px 7px;
  border: 1px solid var(--history-border);
  border-radius: var(--history-radius);
  background: #fff;
  color: var(--history-ink);
  box-shadow: var(--history-shadow);
  cursor: pointer;
  transition: transform .18s ease, border-color .18s ease, background .18s ease, box-shadow .18s ease;
}
.run-history-trigger:hover {
  transform: translateY(-1px);
  border-color: var(--history-accent);
  background: color-mix(in srgb, var(--history-soft) 60%, #fff);
  box-shadow: 0 6px 16px color-mix(in srgb, var(--history-accent) 16%, transparent);
}
.run-history-trigger:focus-visible {
  outline: 3px solid color-mix(in srgb, var(--history-accent) 24%, transparent);
  outline-offset: 2px;
}
.run-history-trigger__icon {
  display: grid;
  place-items: center;
  width: 28px;
  height: 28px;
  flex: 0 0 auto;
  border-radius: calc(var(--history-radius) - 2px);
  background: var(--history-soft);
  color: var(--history-accent-strong);
}
.run-history-trigger__text { display: grid; flex: 1; min-width: 0; text-align: left; }
.run-history-trigger__text b { font-size: 12px; line-height: 1.2; }
.run-history-trigger__text small { overflow: hidden; color: var(--history-muted); font-size: 10px; line-height: 1.3; text-overflow: ellipsis; white-space: nowrap; }
.run-history-overlay { position: fixed; inset: 0; z-index: 2000; background: rgba(15, 23, 42, .28); backdrop-filter: blur(2px); }
.run-history-drawer {
  position: fixed;
  top: 0;
  right: 0;
  z-index: 2001;
  display: flex;
  flex-direction: column;
  width: min(460px, calc(100vw - 18px));
  height: 100vh;
  background: #fff;
  border-left: 1px solid var(--history-border);
  box-shadow: -18px 0 46px rgba(15, 23, 42, .18);
}
.run-history-drawer__head { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; padding: 22px 22px 16px; border-bottom: 1px solid var(--history-border); }
.run-history-drawer__head p { margin: 0 0 4px; color: var(--history-accent); font-size: 10px; font-weight: 800; letter-spacing: .08em; text-transform: uppercase; }
.run-history-drawer__head h2 { margin: 0; color: var(--history-ink); font-size: 18px; font-weight: 800; }
.run-history-drawer__head span { color: var(--history-muted); font-size: 11px; }
.run-history-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 34px;
  height: 34px;
  flex: 0 0 auto;
  border: 1px solid var(--history-border);
  border-radius: calc(var(--history-radius) - 1px);
  background: #fff;
  color: var(--history-ink);
  cursor: pointer;
  transition: transform .18s ease, border-color .18s ease, background .18s ease;
}
.run-history-icon-btn:hover { transform: translateY(-1px); border-color: var(--history-accent); background: color-mix(in srgb, var(--history-soft) 62%, #fff); }
.run-history-drawer__toolbar { display: flex; align-items: center; gap: 7px; padding: 10px 22px; border-bottom: 1px solid color-mix(in srgb, var(--history-border) 70%, #fff); }
.run-history-drawer__toolbar .el-date-editor.el-input { flex: 1; min-width: 0; width: 0; }
.run-history-drawer__toolbar .el-input__wrapper { min-height: 30px; border: 1px solid var(--history-border); border-radius: calc(var(--history-radius) - 2px); background: #fff; box-shadow: none; }
.run-history-drawer__toolbar .el-input__inner { font-size: 11px; }
.run-history-action {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  min-height: 34px;
  padding: 0 12px;
  flex-shrink: 0;
  border: 1px solid var(--history-border);
  border-radius: calc(var(--history-radius) - 1px);
  background: #fff;
  color: var(--history-ink);
  font-size: 12px;
  font-weight: 800;
  cursor: pointer;
  transition: transform .18s ease, border-color .18s ease, background .18s ease, box-shadow .18s ease;
}
.run-history-action:hover { transform: translateY(-1px); border-color: var(--history-accent); background: color-mix(in srgb, var(--history-soft) 62%, #fff); }
.run-history-action:disabled { opacity: .5; cursor: not-allowed; }
.run-history-action--primary { background: linear-gradient(135deg, var(--history-accent), var(--history-accent-strong)); border-color: transparent; color: #fff; box-shadow: 0 8px 18px color-mix(in srgb, var(--history-accent) 22%, transparent); }
.run-history-action--primary:hover { background: linear-gradient(135deg, var(--history-accent), var(--history-accent-strong)); color: #fff; }
.run-history-toolbar-sep { width: 1px; height: 22px; margin: 0 3px; background: var(--history-border); }
.run-history-date-dash, .run-history-toolbar-summary { color: var(--history-muted); font-size: 11px; }
.run-history-toolbar-summary { margin-left: auto; }
.run-history-fade-enter-active, .run-history-fade-leave-active { transition: opacity .18s ease; }
.run-history-fade-enter-from, .run-history-fade-leave-to { opacity: 0; }
.run-history-slide-enter-active, .run-history-slide-leave-active { transition: transform .22s cubic-bezier(.22,1,.36,1); }
.run-history-slide-enter-from, .run-history-slide-leave-to { transform: translateX(100%); }
@media (max-width: 640px) { .run-history-drawer { width: 100vw; } }
@media (prefers-reduced-motion: reduce) { .run-history-trigger, .run-history-fade-enter-active, .run-history-fade-leave-active, .run-history-slide-enter-active, .run-history-slide-leave-active { transition: none; } }
</style>
