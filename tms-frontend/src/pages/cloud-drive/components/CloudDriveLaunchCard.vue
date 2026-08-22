<template>
  <section
    class="cloud-access-pass"
    :class="{
      'is-loading': loading,
      'is-opening': opening,
      'is-ready': ready && !errorMessage,
      'is-opened': opened && !errorMessage,
      'has-error': Boolean(errorMessage),
    }"
    :aria-busy="loading || opening"
  >
    <div class="cloud-access-pass__brand" aria-hidden="true">
      <span class="cloud-access-pass__serial">FACTORY ACCESS</span>
      <span class="cloud-access-pass__folder"><AppIcon name="files" /></span>
      <span class="cloud-access-pass__brand-copy">TOS<br />DRIVE</span>
    </div>

    <div class="cloud-access-pass__body">
      <div class="cloud-access-pass__heading-row">
        <p class="cloud-access-pass__eyebrow">TOS · CLOUD DRIVE</p>
        <div class="cloud-access-pass__status" role="status" aria-live="polite">
          <span class="cloud-access-pass__status-dot" />
          <span>{{ statusLabel }}</span>
        </div>
      </div>

      <h2>{{ t('cloudDrive.title') }}</h2>
      <p class="cloud-access-pass__caption">{{ t('cloudDrive.caption') }}</p>

      <dl class="cloud-access-pass__identity">
        <div>
          <dt>{{ t('cloudDrive.factoryIdentity') }}</dt>
          <dd>{{ tenantName || t('cloudDrive.factoryFallback') }}</dd>
        </div>
        <div>
          <dt>{{ t('cloudDrive.currentIdentity') }}</dt>
          <dd>{{ displayName }}</dd>
          <small v-if="email">{{ email }}</small>
        </div>
      </dl>

      <div v-if="errorMessage" class="cloud-access-pass__error" role="alert">
        <AppIcon name="alert-circle" />
        <span>{{ errorMessage }}</span>
      </div>
      <div v-else class="cloud-access-pass__hint">
        <AppIcon name="browser" />
        <span>{{ t('cloudDrive.newTabHint') }}</span>
      </div>

      <div class="cloud-access-pass__actions">
        <button
          class="cloud-access-pass__launch"
          type="button"
          :disabled="!ready || loading || opening"
          @click="emit('launch')"
        >
          <AppIcon :name="loading || opening ? 'refresh' : 'external-link'" />
          <span>{{ launchLabel }}</span>
        </button>
        <button
          v-if="errorMessage"
          class="cloud-access-pass__retry"
          type="button"
          :disabled="loading"
          @click="emit('retry')"
        >
          <AppIcon name="refresh" />
          <span>{{ t('cloudDrive.retry') }}</span>
        </button>
      </div>
    </div>

  </section>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'

import AppIcon from '../../../shared/ui/AppIcon.vue'

const props = defineProps<{
  loading: boolean
  opening: boolean
  ready: boolean
  opened: boolean
  errorMessage: string
  tenantName: string
  displayName: string
  email: string
}>()

const emit = defineEmits<{
  launch: []
  retry: []
}>()

const { t } = useI18n()

const statusLabel = computed(() => {
  if (props.errorMessage) return t('cloudDrive.accessUnavailable')
  if (props.loading) return t('cloudDrive.checking')
  if (props.opened) return t('cloudDrive.openedStatus')
  return props.ready ? t('cloudDrive.accessReady') : t('cloudDrive.checking')
})

const launchLabel = computed(() => {
  if (props.loading) return t('cloudDrive.loading')
  if (props.opening) return t('cloudDrive.opening')
  if (props.opened) return t('cloudDrive.openAgain')
  return t('cloudDrive.launch')
})
</script>

<style scoped>
.cloud-access-pass {
  position: relative;
  display: grid;
  grid-template-columns: 164px minmax(0, 1fr);
  width: min(920px, 100%);
  min-height: 388px;
  overflow: hidden;
  border: 1px solid rgba(49, 95, 213, 0.14);
  border-radius: 26px;
  background: var(--el-bg-color, #ffffff);
  box-shadow:
    0 30px 80px rgba(32, 54, 100, 0.13),
    0 3px 12px rgba(32, 54, 100, 0.06);
  color: var(--el-text-color-primary, #1f2f52);
  isolation: isolate;
}

.cloud-access-pass__brand {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 25px;
  overflow: hidden;
  background:
    linear-gradient(rgba(255, 255, 255, 0.08) 1px, transparent 1px),
    linear-gradient(90deg, rgba(255, 255, 255, 0.08) 1px, transparent 1px),
    linear-gradient(155deg, #315fd5 0%, #286ecf 42%, #0b8d87 100%);
  background-size: 24px 24px, 24px 24px, auto;
  color: #ffffff;
}

.cloud-access-pass__brand::after {
  position: absolute;
  right: -16px;
  width: 31px;
  height: calc(100% - 54px);
  border: 1px dashed rgba(255, 255, 255, 0.46);
  border-radius: 99px;
  content: '';
  opacity: 0.65;
}

.cloud-access-pass__serial {
  position: absolute;
  top: 24px;
  left: 50%;
  width: max-content;
  font-family: "Cascadia Code", "SFMono-Regular", Consolas, monospace;
  font-size: 9px;
  font-weight: 700;
  letter-spacing: 0.18em;
  opacity: 0.75;
  transform: translateX(-50%);
}

.cloud-access-pass__folder {
  display: grid;
  width: 86px;
  height: 86px;
  place-items: center;
  border: 1px solid rgba(255, 255, 255, 0.46);
  border-radius: 23px;
  background: rgba(255, 255, 255, 0.14);
  box-shadow: 0 18px 36px rgba(17, 57, 123, 0.24);
  backdrop-filter: blur(10px);
}

.cloud-access-pass__folder .app-icon {
  width: 40px;
  height: 40px;
}

.cloud-access-pass__brand-copy {
  font-family: "Cascadia Code", "SFMono-Regular", Consolas, monospace;
  font-size: 12px;
  font-weight: 750;
  line-height: 1.45;
  letter-spacing: 0.17em;
  text-align: center;
}

.cloud-access-pass__body {
  align-self: center;
  padding: 40px 48px 38px;
}

.cloud-access-pass__heading-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 18px;
  margin-bottom: 8px;
}

.cloud-access-pass__status {
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
  gap: 7px;
  min-height: 28px;
  padding: 0 11px;
  border: 1px solid #bce7db;
  border-radius: 99px;
  background: #effbf7;
  color: #087f79;
  font-size: 11px;
  font-weight: 700;
}

.cloud-access-pass__status-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: currentColor;
  box-shadow: 0 0 0 4px rgba(8, 127, 121, 0.1);
}

.cloud-access-pass.is-loading .cloud-access-pass__status {
  border-color: #d9e3f7;
  background: #f4f7fd;
  color: #55709f;
}

.cloud-access-pass.has-error .cloud-access-pass__status {
  border-color: #fecaca;
  background: #fff4f4;
  color: #c24141;
}

.cloud-access-pass__eyebrow {
  margin: 0;
  color: #315fd5;
  font-family: "Cascadia Code", "SFMono-Regular", Consolas, monospace;
  font-size: 10px;
  font-weight: 750;
  letter-spacing: 0.15em;
}

.cloud-access-pass h2 {
  margin: 0;
  color: var(--el-text-color-primary, #203664);
  font-family: "Segoe UI Variable Display", "Microsoft YaHei UI", sans-serif;
  font-size: clamp(30px, 3vw, 40px);
  font-weight: 760;
  letter-spacing: -0.045em;
  line-height: 1.15;
}

.cloud-access-pass__caption {
  margin: 8px 0 25px;
  color: #0b827d;
  font-size: 14px;
  font-weight: 650;
}

.cloud-access-pass__identity {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: 0;
  margin: 0;
  padding: 17px 0;
  border-block: 1px solid var(--el-border-color-lighter, #e6ebf2);
}

.cloud-access-pass__identity > div {
  min-width: 0;
  padding-right: 22px;
}

.cloud-access-pass__identity > div + div {
  padding-left: 22px;
  border-left: 1px solid var(--el-border-color-lighter, #e6ebf2);
}

.cloud-access-pass__identity dt {
  margin-bottom: 5px;
  color: var(--el-text-color-secondary, #8793a7);
  font-size: 10px;
  font-weight: 650;
}

.cloud-access-pass__identity dd {
  overflow: hidden;
  margin: 0;
  color: var(--el-text-color-primary, #263756);
  font-size: 13.5px;
  font-weight: 720;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.cloud-access-pass__identity small {
  display: block;
  overflow: hidden;
  margin-top: 3px;
  color: var(--el-text-color-secondary, #8793a7);
  font-size: 10px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.cloud-access-pass__hint,
.cloud-access-pass__error {
  display: flex;
  align-items: flex-start;
  gap: 9px;
  margin-top: 17px;
  color: var(--el-text-color-secondary, #6f7f98);
  font-size: 11px;
  line-height: 1.55;
}

.cloud-access-pass__hint .app-icon,
.cloud-access-pass__error .app-icon {
  width: 15px;
  height: 15px;
  flex: 0 0 15px;
  margin-top: 1px;
}

.cloud-access-pass__error { color: #b42335; }

.cloud-access-pass__actions {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  margin-top: 20px;
}

.cloud-access-pass__launch,
.cloud-access-pass__retry {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 9px;
  min-height: 44px;
  padding: 0 20px;
  border-radius: 10px;
  font: 650 13px/1 "Segoe UI Variable Text", "Microsoft YaHei UI", sans-serif;
  cursor: pointer;
  transition: transform 0.18s ease, box-shadow 0.18s ease, background 0.18s ease;
}

.cloud-access-pass__launch {
  min-width: 176px;
  border: 1px solid #315fd5;
  background: #315fd5;
  color: #ffffff;
  box-shadow: 0 9px 20px rgba(49, 95, 213, 0.22);
}

.cloud-access-pass__retry {
  border: 1px solid var(--el-border-color, #dbe3ed);
  background: var(--el-bg-color, #ffffff);
  color: var(--el-text-color-regular, #53627a);
}

.cloud-access-pass__launch:hover:not(:disabled),
.cloud-access-pass__launch:focus-visible:not(:disabled) {
  background: #2854c8;
  box-shadow: 0 13px 28px rgba(49, 95, 213, 0.28);
  outline: none;
  transform: translateY(-1px);
}

.cloud-access-pass__retry:hover:not(:disabled),
.cloud-access-pass__retry:focus-visible:not(:disabled) {
  border-color: #8aa7f5;
  color: #315fd5;
  outline: none;
}

.cloud-access-pass button:disabled {
  cursor: wait;
  opacity: 0.58;
}

.cloud-access-pass.is-loading .cloud-access-pass__launch .app-icon,
.cloud-access-pass.is-opening .cloud-access-pass__launch .app-icon {
  animation: cloud-access-spin 0.8s linear infinite;
}

:global(html.dark .cloud-access-pass) {
  border-color: #2e405c;
  background: #101a2b;
  box-shadow: 0 30px 80px rgba(0, 0, 0, 0.35);
}

:global(html.dark .cloud-access-pass__status) {
  border-color: #265e59;
  background: #102f2d;
  color: #66d8cf;
}

@keyframes cloud-access-spin {
  to { transform: rotate(360deg); }
}

@media (max-width: 760px) {
  .cloud-access-pass {
    grid-template-columns: 1fr;
    border-radius: 20px;
  }

  .cloud-access-pass__brand {
    min-height: 132px;
    flex-direction: row;
    gap: 18px;
  }

  .cloud-access-pass__brand::after { display: none; }

  .cloud-access-pass__serial { top: 14px; }

  .cloud-access-pass__folder {
    width: 66px;
    height: 66px;
    border-radius: 18px;
  }

  .cloud-access-pass__folder .app-icon {
    width: 31px;
    height: 31px;
  }

  .cloud-access-pass__body { padding: 32px 24px 28px; }
}

@media (max-width: 520px) {
  .cloud-access-pass__identity { grid-template-columns: 1fr; gap: 14px; }

  .cloud-access-pass__identity > div + div {
    padding-top: 14px;
    padding-left: 0;
    border-top: 1px solid var(--el-border-color-lighter, #e6ebf2);
    border-left: 0;
  }

  .cloud-access-pass__heading-row {
    align-items: flex-start;
    flex-direction: column;
    gap: 10px;
  }

  .cloud-access-pass__launch, .cloud-access-pass__retry { width: 100%; }
}

@media (prefers-reduced-motion: reduce) {
  .cloud-access-pass__launch,
  .cloud-access-pass__retry { transition: none; }
}
</style>
