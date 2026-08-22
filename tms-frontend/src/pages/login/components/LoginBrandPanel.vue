<template>
  <section class="login-brand-panel" aria-label="TOS Trade Operations System">
    <div class="brand-story">
      <p class="brand-story__eyebrow">TRADE OPERATIONS SYSTEM</p>
      <h2>{{ t('auth.brandTagline') }}</h2>
      <div class="brand-story__caption">
        <span aria-hidden="true" />
        <p>{{ t('auth.brandCaption') }}</p>
        <span aria-hidden="true" />
      </div>

      <ul class="brand-capabilities">
        <li v-for="(capability, index) in capabilities" :key="capability">
          <i :class="`capability-dot capability-dot--${index + 1}`" aria-hidden="true" />
          <span>{{ capability }}</span>
        </li>
      </ul>
    </div>

    <TosOperationsIllustration class="brand-illustration" />

  </section>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'

import TosOperationsIllustration from './TosOperationsIllustration.vue'

const { t, tm } = useI18n()
const capabilities = computed(() => tm('auth.brandCapabilities') as string[])
</script>

<style scoped>
.login-brand-panel {
  display: flex;
  flex-direction: column;
  justify-content: center;
  align-items: center;
  min-height: 100vh;
  padding: 60px 34px 20px 15%;
  overflow: hidden;
  background:
    radial-gradient(circle at 80% 18%, rgba(255, 255, 255, 0.92), transparent 31%),
    linear-gradient(145deg, #f1f5ff 0%, #e8efff 58%, #dce8ff 100%);
  color: #263d70;
}

.login-brand-panel::before {
  content: '';
  position: absolute;
  inset: 0;
  background:
    linear-gradient(rgba(79, 124, 247, 0.045) 1px, transparent 1px),
    linear-gradient(90deg, rgba(79, 124, 247, 0.045) 1px, transparent 1px);
  background-size: 36px 36px;
  mask-image: linear-gradient(to bottom, transparent, #000 24%, #000 80%, transparent);
  pointer-events: none;
}

.brand-story {
  position: relative;
  z-index: 1;
  width: min(650px, 100%);
  text-align: center;
}

.brand-story__eyebrow {
  margin: 0 0 10px;
  color: #6681bb;
  font-family: "Cascadia Code", "SFMono-Regular", Consolas, monospace;
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.22em;
}

.brand-story h2 {
  margin: 0;
  color: #243b70;
  font-size: clamp(25px, 2.45vw, 34px);
  font-weight: 800;
  line-height: 1.2;
  letter-spacing: -0.035em;
}

.brand-story__caption {
  display: flex;
  justify-content: center;
  align-items: center;
  gap: 14px;
  margin-top: 14px;
}

.brand-story__caption span {
  width: clamp(46px, 7vw, 112px);
  height: 1px;
  background: linear-gradient(90deg, transparent, rgba(72, 98, 153, 0.34));
}

.brand-story__caption span:last-child {
  transform: scaleX(-1);
}

.brand-story__caption p {
  margin: 0;
  color: #60749e;
  font-size: 13px;
  font-weight: 600;
  line-height: 1.5;
  white-space: nowrap;
}

.brand-capabilities {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  column-gap: 46px;
  row-gap: 11px;
  width: min(520px, 100%);
  margin: 20px auto 0;
  padding: 0;
  color: #6b7ea7;
  font-size: 11px;
  font-weight: 600;
  list-style: none;
  text-align: left;
}

.brand-capabilities li {
  display: flex;
  align-items: center;
  gap: 9px;
  min-width: 0;
}

.capability-dot {
  flex: 0 0 auto;
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: #4f7cf7;
  box-shadow: 0 0 0 4px rgba(79, 124, 247, 0.1);
}

.capability-dot--2,
.capability-dot--4 {
  background: #0f8f87;
  box-shadow: 0 0 0 4px rgba(15, 143, 135, 0.1);
}

.brand-illustration {
  position: relative;
  z-index: 1;
  width: min(680px, 91%);
  margin-top: clamp(-2px, 0.4vh, 7px);
}

:global(html.dark .login-brand-panel) {
  background:
    radial-gradient(circle at 80% 18%, rgba(71, 102, 165, 0.22), transparent 31%),
    linear-gradient(145deg, #14213d 0%, #111d35 58%, #0d192d 100%);
}

:global(html.dark .brand-story h2) {
  color: #dce7ff;
}

:global(html.dark .brand-story__eyebrow),
:global(html.dark .brand-story__caption p),
:global(html.dark .brand-capabilities) {
  color: #93a7ce;
}

@media (max-width: 1100px) {
  .login-brand-panel {
    padding-left: 19%;
  }

  .brand-capabilities {
    column-gap: 24px;
  }
}

@media (max-height: 760px) {
  .login-brand-panel {
    justify-content: flex-start;
    padding-top: 52px;
  }

  .brand-illustration {
    width: min(610px, 88%);
    margin-top: -14px;
  }

  .brand-capabilities {
    margin-top: 14px;
  }
}

/* The brand panel keeps its own visual rhythm outside the workspace layout. */
</style>
