<template>
  <div class="auth-utility-controls">
    <ElDropdown trigger="click" @command="changeLanguage">
      <button class="auth-tool-button" type="button" :aria-label="t('header.language')">
        <ElIcon><Connection /></ElIcon>
        <span>{{ currentLanguageLabel }}</span>
      </button>
      <template #dropdown>
        <ElDropdownMenu>
          <ElDropdownItem command="zh" :disabled="globalStore.language === 'zh'">中文</ElDropdownItem>
          <ElDropdownItem command="en" :disabled="globalStore.language === 'en'">English</ElDropdownItem>
        </ElDropdownMenu>
      </template>
    </ElDropdown>
    <ElTooltip :content="t('auth.darkMode')" placement="bottom">
      <button
        class="auth-tool-button auth-tool-button--icon"
        type="button"
        :aria-label="t('auth.darkMode')"
        @click="toggleDarkMode"
      >
        <ElIcon><Sunny v-if="globalStore.isDark" /><Moon v-else /></ElIcon>
      </button>
    </ElTooltip>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  ElDropdown,
  ElDropdownItem,
  ElDropdownMenu,
  ElIcon,
  ElTooltip,
} from 'element-plus'
import { Connection, Moon, Sunny } from '@element-plus/icons-vue'

import { useGlobalStore } from '../../../app/stores/globalStore'
import { toggleDarkModeWithTransition } from '../../../app/theme'
import { normalizeKoiLanguage } from '../../../languages/language'

const globalStore = useGlobalStore()
const { t } = useI18n()
const currentLanguageLabel = computed(() => globalStore.language === 'zh' ? '中文' : 'English')

function changeLanguage(command: string | number | object): void {
  globalStore.setGlobalState('language', normalizeKoiLanguage(command))
}

async function toggleDarkMode(event: MouseEvent): Promise<void> {
  await toggleDarkModeWithTransition(event, globalStore.isDark, (value) => {
    globalStore.setGlobalState('isDark', value)
  })
}
</script>

<style scoped>
.auth-utility-controls {
  display: flex;
  justify-content: flex-end;
  align-items: center;
  gap: 10px;
}

.auth-tool-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  min-height: 42px;
  padding: 0 14px;
  border: 1px solid var(--el-border-color-lighter, #e2e8f0);
  border-radius: 22px;
  background: var(--el-bg-color-overlay, #ffffff);
  color: var(--el-text-color-primary, #334155);
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  box-shadow: 0 2px 6px rgba(0, 0, 0, 0.04);
  transition: all 0.25s cubic-bezier(0.16, 1, 0.3, 1);
}

.auth-tool-button:hover,
.auth-tool-button:focus-visible {
  color: #315fd5;
  border-color: #8aa7f5;
  background: var(--el-fill-color-light, #eef3ff);
  box-shadow: 0 4px 14px rgba(79, 124, 247, 0.18);
  transform: translateY(-1px);
  outline: none;
}

.auth-tool-button:active {
  transform: translateY(0);
}

.auth-tool-button--icon {
  width: 42px;
  padding: 0;
  font-size: 16px;
}

:global(html.dark .auth-tool-button) {
  border-color: #34445f;
  background: #17243a;
  color: #dce7fb;
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.22);
}

:global(html.dark .auth-tool-button:hover),
:global(html.dark .auth-tool-button:focus-visible) {
  border-color: #4f7cf7;
  background: #203251;
  color: #9fbbff;
}
</style>
