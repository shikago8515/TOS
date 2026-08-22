<template>
  <section class="profile-overview" aria-labelledby="profile-overview-title">
    <h2 id="profile-overview-title">账户资料</h2>

    <div class="profile-overview__rows">
      <button class="profile-row is-action" type="button" @click="$emit('edit')">
        <span class="profile-row__label">
          <ElIcon><User /></ElIcon>
          用户名
        </span>
        <span class="profile-row__value">{{ profile.displayName }}</span>
        <ElIcon class="profile-row__arrow"><ArrowRight /></ElIcon>
      </button>

      <div class="profile-row">
        <span class="profile-row__label">
          <ElIcon><Message /></ElIcon>
          邮箱
        </span>
        <span class="profile-row__value">{{ profile.email }}</span>
        <ElIcon class="profile-row__arrow"><ArrowRight /></ElIcon>
      </div>

      <div class="profile-row">
        <span class="profile-row__label">
          <ElIcon><OfficeBuilding /></ElIcon>
          组织
        </span>
        <span class="profile-row__value">{{ profile.tenantName || '--' }}</span>
        <ElIcon class="profile-row__arrow"><ArrowRight /></ElIcon>
      </div>

      <div class="profile-row">
        <span class="profile-row__label">
          <AppIcon name="shield-check" />
          角色
        </span>
        <span class="profile-row__value">{{ roleSummary }}</span>
        <ElIcon class="profile-row__arrow"><ArrowRight /></ElIcon>
      </div>

      <ElDropdown
        class="profile-row-dropdown"
        trigger="click"
        placement="bottom-end"
        @command="selectLanguage"
      >
        <button class="profile-row is-action" type="button" aria-label="切换界面语言">
          <span class="profile-row__label">
            <AppIcon name="globe" />
            语言
          </span>
          <span class="profile-row__value">{{ languageLabel }}</span>
          <ElIcon class="profile-row__arrow"><ArrowRight /></ElIcon>
        </button>

        <template #dropdown>
          <ElDropdownMenu>
            <ElDropdownItem command="zh" :disabled="globalStore.language === 'zh'">
              简体中文
            </ElDropdownItem>
            <ElDropdownItem command="en" :disabled="globalStore.language === 'en'">
              English
            </ElDropdownItem>
          </ElDropdownMenu>
        </template>
      </ElDropdown>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { ArrowRight, Message, OfficeBuilding, User } from '@element-plus/icons-vue'
import { ElDropdown, ElDropdownItem, ElDropdownMenu, ElIcon } from 'element-plus'

import { useGlobalStore } from '../../../app/stores/globalStore'
import AppIcon from '../../../shared/ui/AppIcon.vue'
import { roleLabel } from '../profileModel'
import type { ProfileOverview } from '../profileTypes'

const props = defineProps<{ profile: ProfileOverview }>()

defineEmits<{ edit: [] }>()

const globalStore = useGlobalStore()
const languageLabel = computed(() => globalStore.language === 'en' ? 'English' : '简体中文')
const roleSummary = computed(() => (
  props.profile.roleCodes.map(roleLabel).join(' / ') || '普通用户'
))

function selectLanguage(command: string | number | object): void {
  if (command !== 'zh' && command !== 'en') return
  globalStore.setGlobalState('language', command)
}
</script>

<style scoped>
.profile-overview {
  margin-bottom: 20px;
}

.profile-overview h2 {
  margin: 0 0 10px;
  color: var(--el-text-color-primary);
  font-size: 15px;
  font-weight: 680;
  line-height: 1.3;
}

.profile-overview__rows {
  border-top: 1px solid var(--el-border-color-lighter);
}

.profile-row-dropdown {
  display: block;
  width: 100%;
}

.profile-row {
  box-sizing: border-box;
  display: grid;
  grid-template-columns: minmax(150px, 0.8fr) minmax(180px, 1fr) 18px;
  align-items: center;
  gap: 16px;
  width: 100%;
  min-height: 47px;
  padding: 0 6px 0 10px;
  border: 0;
  border-bottom: 1px solid var(--el-border-color-lighter);
  background: transparent;
  color: inherit;
  text-align: left;
}

button.profile-row {
  font: inherit;
}

.profile-row.is-action {
  cursor: pointer;
  transition: background 0.16s ease;
}

.profile-row.is-action:hover,
.profile-row.is-action:focus-visible {
  background: color-mix(in srgb, var(--el-color-primary) 4%, transparent);
  outline: none;
}

.profile-row__label {
  display: inline-flex;
  align-items: center;
  gap: 13px;
  color: var(--el-text-color-primary);
  font-size: 12.5px;
  font-weight: 580;
}

.profile-row__label .el-icon,
.profile-row__label .app-icon {
  width: 20px;
  height: 20px;
  flex: 0 0 20px;
  color: var(--el-text-color-regular);
  font-size: 20px;
}

.profile-row__value {
  min-width: 0;
  overflow: hidden;
  color: var(--el-text-color-regular);
  font-size: 12px;
  text-align: right;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.profile-row__arrow {
  color: var(--el-text-color-placeholder);
  font-size: 14px;
}

@media (max-width: 560px) {
  .profile-overview {
    margin-bottom: 28px;
  }

  .profile-row {
    grid-template-columns: minmax(108px, 0.8fr) minmax(0, 1.2fr) 15px;
    gap: 9px;
    min-height: 52px;
    padding-left: 4px;
  }

  .profile-row__label {
    gap: 9px;
    font-size: 11.5px;
  }

  .profile-row__label .el-icon,
  .profile-row__label .app-icon {
    width: 18px;
    height: 18px;
    flex-basis: 18px;
    font-size: 18px;
  }

  .profile-row__value {
    font-size: 11px;
  }
}
</style>
