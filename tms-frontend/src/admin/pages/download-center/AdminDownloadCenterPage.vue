<template>
  <div class="admin-download-center-page">
    <DownloadCenterWorkspace :key="refreshKey" admin-mode backend-target="remote" />

    <el-tooltip v-if="!retentionDrawerVisible" content="文件自动清理" placement="right">
      <button
        class="retention-rail-trigger"
        type="button"
        aria-label="打开文件自动清理"
        aria-controls="download-retention-drawer"
        :aria-expanded="retentionDrawerVisible"
        @click="retentionDrawerVisible = true"
      >
        <el-icon><Clock /></el-icon>
        <span class="retention-rail-trigger__label">自动清理</span>
      </button>
    </el-tooltip>

    <el-drawer
      id="download-retention-drawer"
      v-model="retentionDrawerVisible"
      class="retention-drawer"
      direction="ltr"
      size="430px"
      modal-class="retention-drawer-overlay"
      :modal="true"
      :lock-scroll="false"
      :close-on-click-modal="true"
      append-to-body
      destroy-on-close
    >
      <template #header>
        <div class="retention-drawer__heading">
          <span class="retention-drawer__icon"><el-icon><Clock /></el-icon></span>
          <div>
            <strong>文件自动清理</strong>
            <span>管理下载中心文件保留策略</span>
          </div>
        </div>
      </template>
      <DownloadCenterRetentionPanel @refreshed="handleRetentionRefresh" />
    </el-drawer>
  </div>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import { Clock } from '@element-plus/icons-vue'

import DownloadCenterWorkspace from '../../../features/download-center/DownloadCenterWorkspace.vue'
import DownloadCenterRetentionPanel from './DownloadCenterRetentionPanel.vue'

defineOptions({ name: 'AdminDownloadCenterPage' })

const refreshKey = ref(0)
const retentionDrawerVisible = ref(false)

function handleRetentionRefresh(): void {
  refreshKey.value += 1
}
</script>

<style scoped>
.admin-download-center-page {
  position: relative;
  display: flex;
  min-height: 0;
  height: 100%;
  flex-direction: column;
  background: var(--el-fill-color-extra-light);
}

.retention-rail-trigger {
  position: absolute;
  z-index: 12;
  right: auto;
  bottom: 62px;
  left: 8px;
  display: inline-flex;
  width: 32px;
  height: 32px;
  align-items: center;
  justify-content: center;
  padding: 0;
  border: 1px solid var(--el-border-color-light);
  border-radius: 8px;
  background: var(--el-bg-color);
  color: var(--el-text-color-secondary);
  box-shadow: 0 2px 8px rgba(15, 23, 42, 0.08);
  cursor: pointer;
  opacity: 0.62;
  transition:
    transform 0.18s ease,
    opacity 0.18s ease,
    color 0.2s ease,
    border-color 0.2s ease,
    background 0.2s ease;
}

.retention-rail-trigger .el-icon {
  font-size: 16px;
}

.retention-rail-trigger__label {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  clip-path: inset(50%);
  white-space: nowrap;
}

.retention-rail-trigger:hover,
.retention-rail-trigger:focus-visible {
  transform: translateY(-1px);
  border-color: var(--el-color-primary-light-5);
  background: var(--el-color-primary-light-9);
  color: var(--el-color-primary);
  opacity: 1;
  outline: none;
}

.retention-drawer__heading {
  display: flex;
  min-width: 0;
  align-items: center;
  gap: 12px;
}

.retention-drawer__icon {
  display: grid;
  width: 38px;
  height: 38px;
  flex: 0 0 38px;
  place-items: center;
  border-radius: 10px;
  background: var(--el-color-primary-light-9);
  color: var(--el-color-primary);
  font-size: 19px;
}

.retention-drawer__heading div {
  display: grid;
  gap: 3px;
}

.retention-drawer__heading strong {
  color: var(--el-text-color-primary);
  font-size: 16px;
}

.retention-drawer__heading span:last-child {
  color: var(--el-text-color-secondary);
  font-size: 12px;
}

:global(.retention-drawer.el-drawer) {
  border-right: 1px solid var(--el-border-color-lighter);
  box-shadow: 10px 0 28px rgba(15, 23, 42, 0.12);
}

:global(.retention-drawer-overlay.el-overlay) {
  background: rgba(15, 23, 42, 0.035);
}

:global(.retention-drawer .el-drawer__header) {
  margin-bottom: 0;
  padding: 18px 20px 14px;
  border-bottom: 1px solid var(--el-border-color-lighter);
}

:global(.retention-drawer .el-drawer__body) {
  padding: 0;
}

.admin-download-center-page :deep(.download-center) {
  min-height: 0;
  flex: 1;
}

@media (max-width: 576px) {
  .retention-rail-trigger {
    bottom: 58px;
    left: 6px;
  }

  :global(.retention-drawer.el-drawer) {
    width: 90vw !important;
  }
}
</style>
