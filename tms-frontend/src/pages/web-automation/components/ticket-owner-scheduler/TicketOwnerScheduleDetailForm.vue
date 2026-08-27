<template>
  <form class="schedule-detail-form" @submit.prevent="$emit('saveSchedule')">
    <section class="panel builder-card">
      <header class="builder-card__header">
        <div class="header-left">
          <span class="header-icon">
            <AppIcon :name="editingScheduleId ? 'edit-3' : 'plus'" />
          </span>
          <div class="header-title-row">
            <h3>{{ editingScheduleId ? '编辑定时任务' : '新建定时任务' }}</h3>
            <span v-if="editingScheduleId" class="edit-badge">正在编辑</span>
          </div>
        </div>
        <p class="header-desc">
          {{ editingScheduleId ? '修改配置后点击下方“保存修改”生效' : '配置 SAP 账号、执行周期与辅助表' }}
        </p>
      </header>

      <div class="builder-card__body">
        <!-- 基础信息行 (3 列并排) -->
        <div class="form-section">
          <div class="form-row form-row--3cols">
            <label class="field">
              <span class="field-label">任务名称</span>
              <ElInput
                :model-value="form.scheduleName"
                class="scheduler-input"
                maxlength="80"
                placeholder="例如：每天早上统计 Ticket"
                style="width: 100%"
                @update:model-value="updateField('scheduleName', $event)"
              />
            </label>

            <label class="field">
              <span class="field-label">SAP 登录账号</span>
              <ElSelect
                :model-value="form.accountKey"
                class="scheduler-select"
                filterable
                placeholder="请选择已保存的账号"
                popper-class="ticket-scheduler-select-popper"
                style="width: 100%"
                @update:model-value="updateField('accountKey', $event)"
              >
                <ElOption
                  v-if="selectedAccountFallback"
                  :label="selectedAccountFallback.label"
                  :value="selectedAccountFallback.accountKey"
                />
                <ElOption
                  v-if="!accounts.length && !selectedAccountFallback"
                  label="请先在当前页面保存账号"
                  value=""
                  disabled
                />
                <ElOption
                  v-for="account in accounts"
                  :key="account.accountKey"
                  :label="friendlyAccountLabel(account.accountKey, account.username)"
                  :value="account.accountKey"
                />
              </ElSelect>
            </label>

            <TicketOwnerNotificationEmailField
              :model-value="form.notificationEmail"
              @update:model-value="updateField('notificationEmail', $event)"
            />
          </div>
        </div>

        <!-- 调度策略行 (横向聚合) -->
        <div class="schedule-policy-card">
          <div class="policy-controls">
            <label class="field field--compact">
              <span class="field-label">多久执行一次</span>
              <ElSelect
                :model-value="form.cadence"
                class="scheduler-select"
                popper-class="ticket-scheduler-select-popper"
                style="width: 100%"
                @update:model-value="updateField('cadence', $event)"
              >
                <ElOption label="每天" value="daily" />
                <ElOption label="每周指定日期" value="weekly" />
                <ElOption label="按时间间隔" value="interval" />
              </ElSelect>
            </label>

            <label v-if="form.cadence !== 'interval'" class="field field--compact">
              <span class="field-label">几点执行</span>
              <ElTimePicker
                :model-value="form.runTime"
                class="scheduler-time-picker"
                format="HH:mm"
                value-format="HH:mm"
                :clearable="false"
                :editable="false"
                :teleported="true"
                placeholder="选择时间"
                popper-class="ticket-scheduler-time-popper"
                style="width: 100%"
                @update:model-value="updateField('runTime', $event)"
              />
            </label>

            <label v-else class="field field--compact">
              <span class="field-label">每隔多久</span>
              <div class="input-with-unit">
                <ElInputNumber
                  :model-value="form.intervalMinutes"
                  class="scheduler-number"
                  :min="15"
                  :max="10080"
                  :step="15"
                  :controls="false"
                  style="width: 100%"
                  @update:model-value="updateField('intervalMinutes', Number($event) || 60)"
                />
                <span>分钟</span>
              </div>
            </label>

            <div class="switch-inline">
              <div class="switch-text">
                <strong>自动执行</strong>
                <small><AppIcon name="clock" /> 北京时间 (UTC+8)</small>
              </div>
              <ElSwitch
                :model-value="form.enabled"
                class="scheduler-switch"
                inline-prompt
                active-text="开"
                inactive-text="关"
                @update:model-value="updateField('enabled', Boolean($event))"
              />
            </div>
          </div>

          <!-- 每周模式下的周几按钮 -->
          <div v-if="form.cadence === 'weekly'" class="weekday-inline">
            <span class="weekday-label">执行日：</span>
            <ElCheckboxGroup
              :model-value="form.weekdays"
              class="weekday-options"
              @update:model-value="updateField('weekdays', $event as number[])"
            >
              <ElCheckboxButton
                v-for="weekday in weekdayOptions"
                :key="weekday.value"
                :value="weekday.value"
              >
                {{ weekday.label }}
              </ElCheckboxButton>
            </ElCheckboxGroup>
          </div>
        </div>

        <!-- 辅助数据表 -->
        <TicketOwnerScheduleAuxiliaryFiles
          :saved-files="savedAuxiliaryFiles"
          :release-files="releaseFiles"
          :factory-price-files="factoryPriceFiles"
          @update:release-files="$emit('update:releaseFiles', $event)"
          @update:factory-price-files="$emit('update:factoryPriceFiles', $event)"
          @clear-saved="$emit('clearSaved', $event)"
        />
      </div>
    </section>

    <footer class="scheduler-footer">
      <div class="footer-actions">
        <button
          v-if="editingScheduleId"
          class="button button--secondary"
          type="button"
          @click="$emit('resetForm')"
        >
          放弃修改
        </button>
        <button class="button button--secondary" type="button" @click="$emit('close')">
          取消
        </button>
        <button class="button button--primary" type="submit" :disabled="saving || !canSave">
          <AppIcon :name="saving ? 'loader' : 'check-circle'" :class="{ spin: saving }" />
          {{ editingScheduleId ? '保存修改' : '创建定时任务' }}
        </button>
      </div>
    </footer>
  </form>
</template>

<script setup lang="ts">
import {
  ElCheckboxButton,
  ElCheckboxGroup,
  ElInput,
  ElInputNumber,
  ElOption,
  ElSelect,
  ElSwitch,
  ElTimePicker,
} from 'element-plus'
import AppIcon from '../../../../shared/ui/AppIcon.vue'
import TicketOwnerNotificationEmailField from './TicketOwnerNotificationEmailField.vue'
import TicketOwnerScheduleAuxiliaryFiles from './TicketOwnerScheduleAuxiliaryFiles.vue'
import type { ScheduleAuxiliaryFiles } from './auxiliaryFiles'
import type { Account } from './TicketOwnerScheduleMasterList.vue'

export type ScheduleForm = {
  scheduleName: string
  accountKey: string
  cadence: 'daily' | 'weekly' | 'interval'
  runTime: string
  intervalMinutes: number
  weekdays: number[]
  enabled: boolean
  maxTicketCount: number
  detailConcurrency: number
  notificationEmail: string
}

const props = defineProps<{
  form: ScheduleForm
  editingScheduleId?: string
  selectedAccountFallback?: { accountKey: string; label: string } | null
  accounts: Account[]
  savedAuxiliaryFiles: ScheduleAuxiliaryFiles
  releaseFiles: File[]
  factoryPriceFiles: File[]
  canSave: boolean
  saving: boolean
}>()

const emit = defineEmits<{
  'update:form': [form: ScheduleForm]
  'update:releaseFiles': [files: File[]]
  'update:factoryPriceFiles': [files: File[]]
  clearSaved: [fileType: 'release' | 'factoryPrice']
  saveSchedule: []
  resetForm: []
  close: []
}>()

const weekdayOptions = [
  { value: 1, label: '周一' },
  { value: 2, label: '周二' },
  { value: 3, label: '周三' },
  { value: 4, label: '周四' },
  { value: 5, label: '周五' },
  { value: 6, label: '周六' },
  { value: 7, label: '周日' },
]

function updateField<K extends keyof ScheduleForm>(key: K, value: ScheduleForm[K]): void {
  emit('update:form', {
    ...props.form,
    [key]: value,
  })
}

function friendlyAccountLabel(accountKey: string, username?: string): string {
  const normalizedUsername = String(username || '').trim()
  if (normalizedUsername) return normalizedUsername
  const normalizedAccountKey = String(accountKey || '').trim()
  if (!normalizedAccountKey) return '—'
  return normalizedAccountKey === 'default' ? '默认账号' : normalizedAccountKey
}
</script>

<style scoped>
.schedule-detail-form {
  display: grid;
  min-height: 0;
  height: 100%;
  grid-template-rows: minmax(0, 1fr) auto;
  gap: 12px;
  overflow: hidden;
}

.builder-card {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  border: 1px solid #e2e8f0;
  border-radius: 12px;
  background: #ffffff;
  box-shadow: 0 2px 12px rgba(15, 23, 42, 0.04);
  overflow: hidden;
  align-self: stretch;
}

.builder-card__header {
  display: flex;
  min-height: 48px;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  border-bottom: 1px solid #edf1f5;
  padding: 10px 18px;
  background: #fafcff;
}

.header-left {
  display: flex;
  align-items: center;
  gap: 10px;
}

.header-icon {
  display: grid;
  width: 28px;
  height: 28px;
  place-items: center;
  border-radius: 6px;
  background: #e0f2fe;
  color: #0284c7;
  flex-shrink: 0;
}

.header-title-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.header-title-row h3 {
  margin: 0;
  color: #1e293b;
  font-size: 14px;
  font-weight: 700;
}

.edit-badge {
  padding: 2px 8px;
  border-radius: 999px;
  background: #e0f2fe;
  color: #0284c7;
  font-size: 10px;
  font-weight: 700;
}

.header-desc {
  margin: 0;
  color: #64748b;
  font-size: 11px;
}

.builder-card__body {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  padding: 14px 18px;
  display: flex;
  flex-direction: column;
  gap: 12px;
  scrollbar-color: #cbd5e1 transparent;
  scrollbar-width: thin;
}

.form-section {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.form-row--3cols {
  display: grid;
  grid-template-columns: minmax(0, 1.25fr) minmax(0, 1fr) minmax(0, 1.25fr);
  gap: 12px;
}

.field {
  display: flex;
  flex-direction: column;
  gap: 5px;
  min-width: 0;
}

.field-label {
  color: #475569;
  font-size: 12px;
  font-weight: 600;
}

.schedule-policy-card {
  padding: 12px 14px;
  border: 1px solid #e2e8f0;
  border-radius: 10px;
  background: #f8fafc;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.policy-controls {
  display: grid;
  grid-template-columns: minmax(0, 1.1fr) minmax(0, 1fr) auto;
  align-items: flex-end;
  gap: 14px;
}

.field--compact .field-label {
  color: #475569;
  font-size: 12px;
  font-weight: 600;
}

.input-with-unit {
  display: flex;
  align-items: center;
  gap: 6px;
}

.input-with-unit span {
  color: #64748b;
  font-size: 12px;
  flex-shrink: 0;
}

.switch-inline {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 5px 12px;
  background: #ffffff;
  border: 1px solid #e2e8f0;
  border-radius: 8px;
  height: 34px;
  box-sizing: border-box;
}

.switch-text strong {
  display: block;
  color: #1e293b;
  font-size: 12px;
  white-space: nowrap;
}

.switch-text small {
  display: flex;
  align-items: center;
  gap: 3px;
  color: #64748b;
  font-size: 10px;
  white-space: nowrap;
}

.switch-text small :deep(svg) {
  color: #0ea5e9;
}

.weekday-inline {
  display: flex;
  align-items: center;
  gap: 8px;
  padding-top: 6px;
  border-top: 1px dashed #e2e8f0;
}

.weekday-label {
  color: #475569;
  font-size: 12px;
  font-weight: 600;
  flex-shrink: 0;
}

.weekday-options {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.scheduler-footer {
  box-sizing: border-box;
  padding: 10px 18px 12px;
  margin: 0 -18px;
  border-top: 1px solid #e2e8f0;
  background: #ffffff;
}

.footer-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 10px;
}

.button {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 34px;
  padding: 0 16px;
  border-radius: 6px;
  font-size: 12px;
  font-weight: 700;
  cursor: pointer;
  transition: all 0.15s ease;
}

.button--secondary {
  border: 1px solid #cbd5e1;
  background: #ffffff;
  color: #475569;
}

.button--secondary:hover {
  background: #f8fafc;
  border-color: #94a3b8;
  color: #0f172a;
}

.button--primary {
  border: 1px solid #0ea5e9;
  background: #0ea5e9;
  color: #ffffff;
}

.button--primary:hover:not(:disabled) {
  background: #0284c7;
  border-color: #0284c7;
  transform: translateY(-1px);
}

.button:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.spin {
  animation: spin 1s linear infinite;
}

@keyframes spin {
  from { transform: rotate(0deg); }
  to { transform: rotate(360deg); }
}

@media (max-width: 900px) {
  .form-row--3cols {
    grid-template-columns: 1fr;
  }
  .policy-controls {
    grid-template-columns: 1fr;
  }
}
</style>
