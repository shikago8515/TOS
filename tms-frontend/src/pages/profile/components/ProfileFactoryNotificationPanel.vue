<template>
  <section class="factory-notification-panel" aria-labelledby="factory-notification-title">
    <h2 id="factory-notification-title">工厂文件通知</h2>

    <div class="factory-notification-panel__channel">
      <span class="factory-notification-panel__channel-icon" aria-hidden="true">
        <AppIcon name="mail" />
      </span>
      <span class="factory-notification-panel__copy">
        <strong>邮箱通知</strong>
        <small>关注工厂上传群组文件时发送邮件提醒</small>
      </span>
      <ElSwitch
        v-model="emailEnabled"
        aria-label="开启或关闭工厂文件邮箱通知"
        :disabled="saving"
      />
    </div>

    <div class="factory-notification-panel__factories">
      <div class="factory-notification-panel__label">
        <span>
          <strong>关注工厂</strong>
          <small>{{ selectedFactoryIds.length }} / {{ preferences.factories.length }} 已关注</small>
        </span>
        <button
          v-if="preferences.factories.length > 0"
          type="button"
          :disabled="saving"
          @click="toggleAll"
        >
          {{ allSelected ? '取消全选' : '全选' }}
        </button>
      </div>

      <ElCheckboxGroup v-if="preferences.factories.length > 0" v-model="selectedFactoryIds">
        <ElCheckbox
          v-for="factory in preferences.factories"
          :key="factory.id"
          :value="factory.id"
          :disabled="saving"
        >
          <span class="factory-option">
            <strong>{{ factory.name }}</strong>
            <small>{{ factory.code }}</small>
          </span>
        </ElCheckbox>
      </ElCheckboxGroup>
      <p v-else class="factory-notification-panel__empty">暂无可关注的工厂</p>
    </div>

    <footer>
      <span :class="{ 'is-dirty': dirty }">{{ dirty ? '有未保存的更改' : '设置已同步' }}</span>
      <ElButton type="primary" :loading="saving" :disabled="!dirty" @click="save">
        保存设置
      </ElButton>
    </footer>
  </section>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ElButton, ElCheckbox, ElCheckboxGroup, ElSwitch } from 'element-plus'

import AppIcon from '../../../shared/ui/AppIcon.vue'
import type { FactoryNotificationPreferences } from '../profileTypes'

const props = defineProps<{
  preferences: FactoryNotificationPreferences
  saving: boolean
}>()

const emit = defineEmits<{
  save: [factoryTenantIds: string[], emailEnabled: boolean]
}>()

const selectedFactoryIds = ref<string[]>([])
const emailEnabled = ref(false)

watch(
  () => props.preferences,
  (preferences) => {
    selectedFactoryIds.value = preferences.factories.filter((factory) => factory.selected).map((factory) => factory.id)
    emailEnabled.value = preferences.emailEnabled
  },
  { immediate: true, deep: true },
)

const persistedFactoryIds = computed(() => props.preferences.factories
  .filter((factory) => factory.selected)
  .map((factory) => factory.id)
  .sort())
const normalizedSelection = computed(() => [...new Set(selectedFactoryIds.value)].sort())
const dirty = computed(() => emailEnabled.value !== props.preferences.emailEnabled
  || normalizedSelection.value.join('|') !== persistedFactoryIds.value.join('|'))
const allSelected = computed(() => props.preferences.factories.length > 0
  && selectedFactoryIds.value.length === props.preferences.factories.length)

function toggleAll(): void {
  selectedFactoryIds.value = allSelected.value
    ? []
    : props.preferences.factories.map((factory) => factory.id)
}

function save(): void {
  if (!dirty.value || props.saving) return
  emit('save', normalizedSelection.value, emailEnabled.value)
}
</script>

<style scoped>
.factory-notification-panel {
  width: 100%;
  min-width: 0;
  margin-bottom: 20px;
  color: var(--el-text-color-primary);
}

.factory-notification-panel h2 {
  margin: 0 0 10px;
  color: var(--el-text-color-primary);
  font-size: 15px;
  font-weight: 680;
  line-height: 1.3;
}

.factory-notification-panel__channel {
  box-sizing: border-box;
  display: grid;
  grid-template-columns: 25px minmax(0, 1fr) auto;
  align-items: center;
  gap: 15px;
  min-height: 54px;
  padding: 0 10px;
  border-top: 1px solid var(--el-border-color-lighter);
  border-bottom: 1px solid var(--el-border-color-lighter);
}

.factory-notification-panel__channel-icon {
  display: grid;
  place-items: center;
  color: var(--el-text-color-regular);
}

.factory-notification-panel__channel-icon .app-icon {
  width: 20px;
  height: 20px;
}

.factory-notification-panel__copy,
.factory-notification-panel__copy strong,
.factory-notification-panel__copy small,
.factory-notification-panel__label span,
.factory-notification-panel__label strong,
.factory-notification-panel__label small {
  display: block;
}

.factory-notification-panel__copy strong,
.factory-notification-panel__label strong {
  font-size: 12.5px;
  font-weight: 620;
  line-height: 1.35;
}

.factory-notification-panel__copy small,
.factory-notification-panel__label small {
  margin-top: 3px;
  color: var(--el-text-color-secondary);
  font-size: 10.5px;
  line-height: 1.35;
}

.factory-notification-panel__factories {
  padding-top: 14px;
}

.factory-notification-panel__label {
  display: flex;
  align-items: center;
  justify-content: space-between;
  min-height: 34px;
  padding: 0 10px 8px;
}

.factory-notification-panel__label button {
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--el-color-primary);
  font: inherit;
  font-size: 11px;
  font-weight: 680;
  cursor: pointer;
}

.factory-notification-panel :deep(.el-checkbox-group) {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  border-top: 1px solid var(--el-border-color-lighter);
}

.factory-notification-panel :deep(.el-checkbox) {
  box-sizing: border-box;
  width: 100%;
  min-height: 50px;
  margin: 0;
  padding: 8px 12px 8px 0;
  border-bottom: 1px solid var(--el-border-color-lighter);
}

.factory-notification-panel :deep(.el-checkbox:nth-child(odd)) {
  border-right: 1px solid var(--el-border-color-lighter);
}

.factory-notification-panel :deep(.el-checkbox:nth-child(even)) {
  padding-left: 14px;
}

.factory-notification-panel :deep(.el-checkbox__input.is-checked .el-checkbox__inner),
.factory-notification-panel :deep(.el-switch.is-checked .el-switch__core) {
  border-color: var(--el-color-primary);
  background: var(--el-color-primary);
}

.factory-option {
  display: grid;
  gap: 2px;
}

.factory-option strong {
  color: var(--el-text-color-primary);
  font-size: 12px;
  font-weight: 680;
}

.factory-option small {
  color: var(--el-text-color-secondary);
  font-size: 9px;
}

.factory-notification-panel__empty {
  margin: 0;
  padding: 16px 10px;
  border-top: 1px solid var(--el-border-color-lighter);
  border-bottom: 1px solid var(--el-border-color-lighter);
  color: var(--el-text-color-secondary);
  font-size: 11px;
}

.factory-notification-panel footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  min-height: 54px;
  border-bottom: 1px solid var(--el-border-color-lighter);
}

.factory-notification-panel footer > span {
  color: var(--el-text-color-secondary);
  font-size: 10px;
}

.factory-notification-panel footer > span.is-dirty {
  color: var(--el-color-warning);
}

.factory-notification-panel :deep(.el-button--primary) {
  border-color: var(--el-color-primary);
  border-radius: 6px;
  background: var(--el-color-primary);
}

@media (max-width: 640px) {
  .factory-notification-panel :deep(.el-checkbox-group) { grid-template-columns: 1fr; }
  .factory-notification-panel :deep(.el-checkbox:nth-child(odd)) { border-right: 0; }
  .factory-notification-panel :deep(.el-checkbox:nth-child(even)) { padding-left: 0; }
}
</style>
