<template>
  <section class="preferences-panel">
    <header>
      <div class="preferences-panel__icon">
        <ElIcon><Setting /></ElIcon>
      </div>
      <div>
        <h3>工作台偏好设置</h3>
        <p>个性化偏好将保存在当前设备，并即时同步应用至 TOS 全局工作台。</p>
      </div>
    </header>

    <div class="preference-row">
      <div>
        <strong>界面语言</strong>
        <span>控制全局菜单、提示与组件语言。</span>
      </div>
      <ElRadioGroup v-model="language" aria-label="界面语言">
        <ElRadioButton value="zh">简体中文</ElRadioButton>
        <ElRadioButton value="en">English</ElRadioButton>
      </ElRadioGroup>
    </div>

    <div class="preference-row">
      <div>
        <strong>显示主题</strong>
        <span>根据当前办公光照环境选择最佳视觉模式。</span>
      </div>
      <ElRadioGroup v-model="theme" aria-label="显示主题">
        <ElRadioButton value="light"><ElIcon><Sunny /></ElIcon>浅色模式</ElRadioButton>
        <ElRadioButton value="dark"><ElIcon><Moon /></ElIcon>深色模式</ElRadioButton>
      </ElRadioGroup>
    </div>

    <div class="preference-row">
      <div>
        <strong>布局密度</strong>
        <span>调整视图中表单、控件及数据表格的界面紧凑度。</span>
      </div>
      <ElRadioGroup v-model="dimension" aria-label="布局密度">
        <ElRadioButton value="large">宽松</ElRadioButton>
        <ElRadioButton value="default">标准</ElRadioButton>
        <ElRadioButton value="small">紧凑</ElRadioButton>
      </ElRadioGroup>
    </div>

    <ElAlert type="info" :closable="false" show-icon>
      偏好设置复用 TOS 本地存储机制，不影响账号角色权限或云端同步状态。
    </ElAlert>
  </section>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { Moon, Setting, Sunny } from '@element-plus/icons-vue'
import { ElAlert, ElIcon, ElRadioButton, ElRadioGroup } from 'element-plus'

import { useGlobalStore, type ElementPlusDimension } from '../../../app/stores/globalStore'
import type { KoiLanguage } from '../../../languages/language'

const globalStore = useGlobalStore()

const language = computed<KoiLanguage>({
  get: () => globalStore.language,
  set: (value) => globalStore.setGlobalState('language', value),
})

const theme = computed<'light' | 'dark'>({
  get: () => globalStore.isDark ? 'dark' : 'light',
  set: (value) => globalStore.setGlobalState('isDark', value === 'dark'),
})

const dimension = computed<ElementPlusDimension>({
  get: () => globalStore.dimension,
  set: (value) => globalStore.setGlobalState('dimension', value),
})
</script>

<style scoped>
.preferences-panel {
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 16px;
  background: var(--el-bg-color);
  box-shadow: 0 4px 18px rgba(0, 0, 0, 0.03);
  overflow: hidden;
}

.preferences-panel header {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 20px 24px;
  border-bottom: 1px solid var(--el-border-color-lighter);
  background: color-mix(in srgb, var(--el-color-primary) 3%, var(--el-bg-color));
}

.preferences-panel__icon {
  flex: 0 0 42px;
  width: 42px;
  height: 42px;
  display: grid;
  place-items: center;
  border-radius: 12px;
  color: var(--el-color-primary);
  background: color-mix(in srgb, var(--el-color-primary) 12%, transparent);
  font-size: 20px;
}

.preferences-panel h3 { margin: 0; color: var(--el-text-color-primary); font-size: 17px; font-weight: 700; }
.preferences-panel p { margin: 3px 0 0; color: var(--el-text-color-secondary); font-size: 12.5px; }

.preference-row {
  display: grid;
  grid-template-columns: minmax(220px, 1fr) auto;
  align-items: center;
  gap: 20px;
  padding: 18px 24px;
  border-bottom: 1px solid var(--el-border-color-lighter);
  transition: background 0.18s ease;
}

.preference-row:hover {
  background: color-mix(in srgb, var(--el-color-primary) 2%, var(--el-bg-color));
}

.preference-row strong { display: block; color: var(--el-text-color-primary); font-size: 14px; font-weight: 650; }
.preference-row span { display: block; margin-top: 4px; color: var(--el-text-color-secondary); font-size: 12.5px; }
.preference-row :deep(.el-radio-button__inner) { min-width: 92px; border-radius: 8px; font-weight: 500; }
.preference-row .el-icon { margin-right: 5px; vertical-align: -2px; }
.preferences-panel > .el-alert { margin: 18px 24px 22px; width: auto; border-radius: 10px; }

@media (max-width: 700px) {
  .preference-row { grid-template-columns: 1fr; align-items: flex-start; padding: 16px 20px; }
  .preference-row :deep(.el-radio-group) { display: flex; width: 100%; }
  .preference-row :deep(.el-radio-button) { flex: 1; }
  .preference-row :deep(.el-radio-button__inner) { width: 100%; min-width: 0; }
}
</style>
