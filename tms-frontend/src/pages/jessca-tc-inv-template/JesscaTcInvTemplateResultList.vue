<template>
  <section
    v-if="items.length > 0"
    class="result-list"
    :aria-label="text('TC INV 处理结果')"
  >
    <header class="result-list__header">
      <div class="result-list__title">
        <AppIcon name="files" />
        <h3>{{ text('文件处理结果') }}</h3>
      </div>
      <span class="result-list__count">{{ items.length }}</span>
    </header>

    <div class="result-list__items">
      <article
        v-for="item in items"
        :key="item.id"
        class="result-item"
        :class="`result-item--${item.status}`"
      >
        <div class="result-item__icon">
          <AppIcon :name="statusIcon(item.status)" />
        </div>

        <div class="result-item__content">
          <div class="result-item__heading">
            <strong class="result-item__filename">{{ item.inputFilename }}</strong>
            <span
              class="result-item__status"
              aria-live="polite"
              aria-atomic="true"
            >
              {{ text(statusLabel(item.status)) }}
            </span>
          </div>

          <dl class="result-item__details">
            <div>
              <dt>{{ text('Invoice No.') }}</dt>
              <dd>{{ item.invoiceNumber || '—' }}</dd>
            </div>
            <div>
              <dt>{{ text(item.status === 'success' && item.outputFilename ? '输出文件' : '处理信息') }}</dt>
              <dd>{{ item.outputFilename || text(item.message) || '—' }}</dd>
            </div>
          </dl>

          <ul v-if="item.warnings.length > 0" class="result-item__warnings" role="status">
            <li v-for="warning in item.warnings" :key="warning">
              <AppIcon name="alert-circle" />
              <span>{{ text(warning) }}</span>
            </li>
          </ul>
        </div>

        <div class="result-item__actions">
          <button
            v-if="item.status === 'success' && item.outputFilename"
            type="button"
            class="result-action result-action--download"
            data-action="download"
            :disabled="disabled"
            @click="emit('download', item.id)"
          >
            <AppIcon name="download" />
            {{ text('下载') }}
          </button>
          <button
            v-else-if="item.status === 'error'"
            type="button"
            class="result-action result-action--retry"
            data-action="retry"
            :disabled="disabled"
            @click="emit('retry', item.id)"
          >
            <AppIcon name="refresh-cw" />
            {{ text('重试') }}
          </button>
        </div>
      </article>
    </div>
  </section>
</template>

<script setup lang="ts">
import { useAppLanguage } from '../../shared/i18n/appLanguage'
import AppIcon from '../../shared/ui/AppIcon.vue'

export type JesscaTcInvTemplateResultItem = {
  id: string
  inputFilename: string
  status: 'pending' | 'processing' | 'success' | 'error'
  invoiceNumber: string
  outputFilename: string
  message: string
  warnings: string[]
}

withDefaults(defineProps<{
  items: JesscaTcInvTemplateResultItem[]
  disabled?: boolean
}>(), {
  disabled: false,
})

const emit = defineEmits<{
  download: [id: string]
  retry: [id: string]
}>()

const { text } = useAppLanguage()

function statusLabel(status: JesscaTcInvTemplateResultItem['status']): string {
  return {
    pending: '待处理',
    processing: '处理中',
    success: '成功',
    error: '失败',
  }[status]
}

function statusIcon(status: JesscaTcInvTemplateResultItem['status']): string {
  return {
    pending: 'clock',
    processing: 'loader',
    success: 'check-circle',
    error: 'alert-circle',
  }[status]
}
</script>

<style scoped>
.result-list {
  display: grid;
  gap: 14px;
  margin-top: 20px;
  padding: 20px;
  background: #ffffff;
  border: 1px solid #e8eef3;
  border-radius: 16px;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.03);
}

.result-list__header,
.result-item__heading,
.result-item__actions,
.result-list__title {
  display: flex;
  align-items: center;
}

.result-list__header {
  justify-content: space-between;
  gap: 12px;
}

.result-list__title {
  gap: 10px;
  color: #0f766e;
}

.result-list__title h3 {
  margin: 0;
  color: #1e293b;
  font-size: 17px;
}

.result-list__count {
  min-width: 28px;
  padding: 4px 9px;
  color: #0f766e;
  background: #f0fdfa;
  border: 1px solid #99f6e4;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 700;
  text-align: center;
}

.result-list__items {
  display: grid;
  gap: 10px;
}

.result-item {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: start;
  gap: 12px;
  padding: 14px;
  background: #f8fafc;
  border: 1px solid #e8eef3;
  border-radius: 12px;
}

.result-item__icon {
  display: grid;
  place-items: center;
  width: 32px;
  height: 32px;
  border-radius: 10px;
}

.result-item--pending .result-item__icon,
.result-item--processing .result-item__icon {
  color: #64748b;
  background: #e2e8f0;
}

.result-item--success .result-item__icon {
  color: #059669;
  background: #d1fae5;
}

.result-item--error .result-item__icon {
  color: #dc2626;
  background: #fee2e2;
}

.result-item__content {
  min-width: 0;
}

.result-item__heading {
  justify-content: space-between;
  gap: 10px;
}

.result-item__filename {
  overflow: hidden;
  color: #1e293b;
  font-size: 14px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.result-item__status {
  flex: none;
  color: #64748b;
  font-size: 12px;
  font-weight: 700;
}

.result-item--success .result-item__status { color: #059669; }
.result-item--error .result-item__status { color: #dc2626; }

.result-item__details {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
  margin: 10px 0 0;
}

.result-item__details div { min-width: 0; }
.result-item__details dt { color: #94a3b8; font-size: 11px; }
.result-item__details dd {
  overflow: hidden;
  margin: 2px 0 0;
  color: #334155;
  font-size: 13px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.result-item__warnings {
  display: grid;
  gap: 4px;
  margin: 8px 0 0;
  padding: 0;
  color: #b45309;
  font-size: 12px;
  list-style: none;
}

.result-item__warnings li {
  display: flex;
  align-items: center;
  gap: 5px;
}

.result-item__warnings .app-icon { width: 14px; height: 14px; }
.result-item__actions { align-self: center; }

.result-action {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 7px 11px;
  border: 1px solid transparent;
  border-radius: 8px;
  font-size: 12px;
  font-weight: 700;
  cursor: pointer;
}

.result-action:disabled { cursor: not-allowed; opacity: 0.55; }
.result-action--download { color: #0f766e; background: #ccfbf1; border-color: #99f6e4; }
.result-action--retry { color: #b45309; background: #fef3c7; border-color: #fde68a; }
.result-action .app-icon { width: 14px; height: 14px; }

@media (max-width: 640px) {
  .result-item { grid-template-columns: auto minmax(0, 1fr); }
  .result-item__actions { grid-column: 2; justify-content: flex-start; }
}
</style>
