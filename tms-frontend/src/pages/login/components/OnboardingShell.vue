<template>
  <main class="onboarding-shell">
    <!-- 动态环境渐变背景（与登录页同款设计语言） -->
    <div class="onboarding-background" aria-hidden="true">
      <span class="onboarding-orb onboarding-orb--teal" />
      <span class="onboarding-orb onboarding-orb--sky" />
      <div class="onboarding-grid-mesh" />
    </div>

    <div class="onboarding-shell__topbar">
      <RouterLink class="onboarding-shell__brand" to="/login" aria-label="TOS Workstation">
        <TosBrandLogo />
        <span><strong>TOS</strong><small>WORKSTATION</small></span>
      </RouterLink>
      <AuthUtilityControls />
    </div>

    <section class="onboarding-shell__card">
      <header>
        <span class="onboarding-shell__eyebrow">IDENTITY ACCESS</span>
        <h1>{{ title }}</h1>
        <p>{{ subtitle }}</p>
      </header>
      <slot />
    </section>
  </main>
</template>

<script setup lang="ts">
import { RouterLink } from 'vue-router'

import TosBrandLogo from '../../../shared/ui/TosBrandLogo.vue'
import AuthUtilityControls from './AuthUtilityControls.vue'

defineProps<{
  title: string
  subtitle: string
}>()
</script>

<style scoped>
.onboarding-shell {
  position: relative;
  min-height: 100vh;
  display: grid;
  grid-template-rows: auto 1fr;
  padding: 24px clamp(20px, 4vw, 60px) 42px;
  overflow: hidden;
  background: var(--portal-bg, #fbfcfe);
  color: var(--el-text-color-primary, #172033);
  isolation: isolate;
}

/* ── 动态环境渐变背景 ── */
.onboarding-background {
  position: absolute;
  inset: 0;
  z-index: -1;
  overflow: hidden;
  pointer-events: none;
}

.onboarding-orb {
  position: absolute;
  border-radius: 50%;
  filter: blur(84px);
  opacity: 0.5;
  will-change: transform;
  animation: onboarding-drift 26s ease-in-out infinite alternate;
}

.onboarding-orb--teal {
  top: -20%;
  left: -10%;
  width: 56vmax;
  height: 56vmax;
  background: radial-gradient(circle, rgba(79, 124, 247, 0.3) 0%, transparent 65%);
}

.onboarding-orb--sky {
  right: -14%;
  bottom: -24%;
  width: 60vmax;
  height: 60vmax;
  background: radial-gradient(circle, rgba(15, 143, 135, 0.22) 0%, transparent 65%);
  animation-delay: -11s;
}

@keyframes onboarding-drift {
  from {
    transform: translate3d(-3%, -2%, 0) scale(1);
  }

  to {
    transform: translate3d(4%, 5%, 0) scale(1.12);
  }
}

.onboarding-grid-mesh {
  position: absolute;
  inset: 0;
  background:
    linear-gradient(rgba(79, 124, 247, 0.05) 1px, transparent 1px),
    linear-gradient(90deg, rgba(79, 124, 247, 0.05) 1px, transparent 1px);
  background-size: 42px 42px;
  mask: radial-gradient(circle at 50% 42%, #000 24%, transparent 78%);
}

.onboarding-shell__topbar {
  position: relative;
  z-index: 1;
  display: flex;
  justify-content: space-between;
  align-items: center;
}

.onboarding-shell__brand {
  display: flex;
  align-items: center;
  gap: 10px;
  color: var(--el-text-color-primary, #172033);
  text-decoration: none;
}

.onboarding-shell__brand :deep(svg) { width: 40px; height: 40px; }
.onboarding-shell__brand strong,
.onboarding-shell__brand small { display: block; }
.onboarding-shell__brand strong { font-size: 20px; letter-spacing: -0.04em; }
.onboarding-shell__brand small { margin-top: 1px; color: var(--el-text-color-secondary, #6a7a90); font-size: 9px; letter-spacing: 0.08em; }

/* 玻璃卡片 */
.onboarding-shell__card {
  position: relative;
  z-index: 1;
  align-self: center;
  justify-self: center;
  width: min(560px, 100%);
  margin: 34px 0;
  padding: clamp(28px, 4vw, 44px);
  border: 1px solid var(--portal-card-border, rgba(255, 255, 255, 0.65));
  border-radius: 24px;
  background: var(--portal-card-bg, rgba(255, 255, 255, 0.74));
  box-shadow:
    0 32px 72px rgba(15, 23, 42, 0.16),
    inset 0 1px 0 rgba(255, 255, 255, 0.7);
  backdrop-filter: blur(28px) saturate(1.4);
  -webkit-backdrop-filter: blur(28px) saturate(1.4);
  animation: onboarding-card-enter 0.7s cubic-bezier(0.16, 1, 0.3, 1) both;
}

@keyframes onboarding-card-enter {
  from {
    opacity: 0;
    transform: translateY(26px) scale(0.985);
  }

  to {
    opacity: 1;
    transform: translateY(0) scale(1);
  }
}

header { margin-bottom: 26px; text-align: center; }
.onboarding-shell__eyebrow { color: #315fd5; font-size: 11px; font-weight: 750; letter-spacing: 0.16em; }
h1 { margin: 9px 0 8px; font-size: clamp(27px, 4vw, 35px); letter-spacing: -0.035em; }
header p { margin: 0; color: var(--el-text-color-secondary, #64748b); line-height: 1.65; }

/* ── 暗色主题 ── */
:global(html.dark .onboarding-shell) {
  background: #0b1220;
}

:global(html.dark .onboarding-grid-mesh) {
  background:
    linear-gradient(rgba(93, 120, 180, 0.06) 1px, transparent 1px),
    linear-gradient(90deg, rgba(93, 120, 180, 0.06) 1px, transparent 1px);
  background-size: 42px 42px;
}

:global(html.dark .onboarding-orb--teal) {
  background: radial-gradient(circle, rgba(79, 124, 247, 0.34) 0%, transparent 65%);
}

:global(html.dark .onboarding-orb--sky) {
  background: radial-gradient(circle, rgba(15, 143, 135, 0.3) 0%, transparent 65%);
}

:global(html.dark .onboarding-shell__card) {
  background: rgba(13, 21, 38, 0.66);
  border-color: rgba(148, 163, 184, 0.16);
  box-shadow: 0 32px 72px rgba(0, 0, 0, 0.5), inset 0 1px 0 rgba(255, 255, 255, 0.08);
}

@media (prefers-reduced-motion: reduce) {
  .onboarding-orb,
  .onboarding-shell__card {
    animation: none;
  }
}

@media (max-width: 560px) {
  .onboarding-shell { padding: 18px 14px 24px; }
  .onboarding-shell__card { padding: 25px 20px; }
  .onboarding-shell__brand small { display: none; }
}
</style>
