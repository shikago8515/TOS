<template>
  <Teleport to="body">
    <transition name="spr-fade">
      <div v-if="open" class="spr-overlay" @mousedown.self="requestClose">
        <section
          ref="dialogRef"
          class="spr-dialog"
          role="dialog"
          tabindex="-1"
          aria-modal="true"
          aria-labelledby="sample-pdf-review-title"
        >
          <header class="spr-header">
            <div class="spr-header__mark"><AppIcon name="file-search" /></div>
            <div class="spr-header__copy">
              <div class="spr-kicker">Shipping Order / PDF 汇总</div>
              <h2 id="sample-pdf-review-title">确认识别结果</h2>
              <p>箱数非空表示新批次；空白行沿用上一批设备编号。</p>
            </div>
            <div class="spr-metrics" aria-label="识别统计">
              <span><b>{{ sources.length }}</b> 份 PDF</span>
              <span><b>{{ draftRows.length }}</b> 行 PO</span>
              <span class="spr-metrics__batch"><b>{{ batchCount }}</b> 个批次</span>
            </div>
            <button class="spr-close" type="button" :disabled="busy" aria-label="关闭" @click="requestClose">
              <AppIcon name="x" />
            </button>
          </header>

          <div class="spr-rule">
            <AppIcon name="info" />
            <span>
              只需检查 <strong>Purchase Order</strong> 和 <strong>No. of Carton</strong>。
              Change Equipment ID 从 1111 开始自动计算，不能手工修改。
            </span>
          </div>

          <div v-if="blockingCount" class="spr-notice spr-notice--error">
            <AppIcon name="alert-circle" />
            <span>还有 {{ blockingCount }} 行错误，修正后才能确认并执行。</span>
          </div>
          <div v-else-if="cartonTotalMismatches.length" class="spr-notice spr-notice--error">
            <AppIcon name="alert-circle" />
            <div class="spr-total-mismatches">
              <strong>箱数合计与源 PDF 的 Shipping Totals 不一致，不能执行。</strong>
              <span v-for="mismatch in cartonTotalMismatches" :key="mismatch.sourceId">
                {{ mismatch.sourceFile }}：当前合计 {{ mismatch.actual }}，PDF 合计 {{ mismatch.expected }}。
              </span>
            </div>
          </div>
          <div v-else-if="warningCount" class="spr-notice spr-notice--warning">
            <AppIcon name="info" />
            <span>有 {{ warningCount }} 条识别提示，请核对后再继续。</span>
          </div>
          <div v-else class="spr-notice spr-notice--success">
            <AppIcon name="check-circle" />
            <span>格式检查通过。确认后才会生成并存档最终 Excel。</span>
          </div>

          <div class="spr-table-wrap">
            <table class="spr-table">
              <thead>
                <tr>
                  <th class="spr-col-seq">行</th>
                  <th>来源 PDF</th>
                  <th>Purchase Order</th>
                  <th>Change Equipment ID</th>
                  <th>No. of Carton</th>
                </tr>
              </thead>
              <tbody>
                <template v-for="(row, rowIndex) in draftRows" :key="row.rowId">
                  <tr :class="{ 'spr-row--batch': isBatchStart(row), 'spr-row--error': rowHasError(row) }">
                    <td class="spr-seq">{{ rowIndex + 1 }}</td>
                    <td>
                      <div class="spr-source">
                        <span class="spr-source__index">PDF {{ sourceIndex(row.sourceId) }}</span>
                        <strong :title="row.sourceFile">{{ row.sourceFile }}</strong>
                        <small>第 {{ row.sourcePage }} 页</small>
                      </div>
                    </td>
                    <td>
                      <input
                        class="spr-input spr-input--po"
                        :class="{ 'spr-input--error': fieldHasError(row, 'purchaseOrder') }"
                        :value="row.purchaseOrder"
                        inputmode="numeric"
                        maxlength="10"
                        aria-label="Purchase Order"
                        @input="updateRow(rowIndex, 'purchaseOrder', $event)"
                      />
                    </td>
                    <td>
                      <div class="spr-equipment" :class="{ 'spr-equipment--empty': !row.changeEquipmentId }">
                        <span class="spr-equipment__rail" />
                        <div>
                          <small>{{ isBatchStart(row) ? '新批次' : '沿用上一批' }}</small>
                          <strong>{{ row.changeEquipmentId || '待确定' }}</strong>
                        </div>
                      </div>
                    </td>
                    <td>
                      <div class="spr-carton-cell">
                        <input
                          class="spr-input spr-input--carton"
                          :class="{ 'spr-input--error': fieldHasError(row, 'noOfCarton') }"
                          :value="row.noOfCarton"
                          inputmode="numeric"
                          aria-label="No. of Carton"
                          placeholder="空白 = 沿用"
                          @input="updateRow(rowIndex, 'noOfCarton', $event)"
                        />
                        <span v-if="isBatchStart(row)" class="spr-batch-flag">批次起点</span>
                      </div>
                    </td>
                  </tr>
                  <tr v-if="row.issues.length" class="spr-issues-row">
                    <td />
                    <td colspan="4">
                      <div class="spr-issues">
                        <span
                          v-for="issueItem in row.issues"
                          :key="`${row.rowId}-${issueItem.code}`"
                          :class="`spr-issue spr-issue--${issueItem.severity}`"
                        >
                          {{ issueItem.message }}
                        </span>
                      </div>
                    </td>
                  </tr>
                </template>
              </tbody>
            </table>
          </div>

          <footer class="spr-footer">
            <div class="spr-footer__note">
              <AppIcon name="database" />
              <span>确认时会存档全部源 PDF 和修改后的三列 Excel，然后立即执行独立样品自动化流程。</span>
            </div>
            <div class="spr-footer__actions">
              <button class="spr-button" type="button" :disabled="busy" @click="requestClose">返回修改文件</button>
              <button
                class="spr-button spr-button--primary"
                type="button"
                :disabled="busy || !canConfirm"
                @click="confirmRows"
              >
                <AppIcon :name="busy ? 'loader' : 'play-circle'" :class="{ 'spr-spin': busy }" />
                {{ busy ? busyLabel : '确认、存档并执行' }}
              </button>
            </div>
          </footer>
        </section>
      </div>
    </transition>
  </Teleport>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import AppIcon from '../../../shared/ui/AppIcon.vue'
import {
  findSamplePdfCartonTotalMismatches,
  hasBlockingSamplePdfIssues,
  recalculateSamplePdfRows,
  type SamplePdfSourceSummary,
  type SamplePdfSummaryRow,
} from '../sampleAutomationPdfApi'

const props = withDefaults(defineProps<{
  open: boolean
  rows: SamplePdfSummaryRow[]
  sources: SamplePdfSourceSummary[]
  busy?: boolean
  busyLabel?: string
}>(), {
  busy: false,
  busyLabel: '正在存档并执行...',
})

const emit = defineEmits<{
  close: []
  confirm: [rows: SamplePdfSummaryRow[]]
}>()

const dialogRef = ref<HTMLElement | null>(null)
const draftRows = ref<SamplePdfSummaryRow[]>([])

const batchCount = computed(() => new Set(
  draftRows.value.map((row) => row.changeEquipmentId).filter(Boolean),
).size)
const blockingCount = computed(() => draftRows.value.filter(rowHasError).length)
const warningCount = computed(() => draftRows.value.reduce(
  (count, row) => count + row.issues.filter((item) => item.severity === 'warning').length,
  0,
))
const cartonTotalMismatches = computed(() => findSamplePdfCartonTotalMismatches(
  draftRows.value,
  props.sources,
))
const canConfirm = computed(() => (
  !hasBlockingSamplePdfIssues(draftRows.value) && cartonTotalMismatches.value.length === 0
))

watch(() => props.rows, (rows) => {
  draftRows.value = recalculateSamplePdfRows(rows.map((row) => ({
    ...row,
    issues: row.issues.map((item) => ({ ...item })),
  })))
}, { immediate: true })

watch(() => props.open, (open) => {
  if (!open) return
  void nextTick(() => dialogRef.value?.focus())
})

onMounted(() => document.addEventListener('keydown', handleKeydown))
onBeforeUnmount(() => document.removeEventListener('keydown', handleKeydown))

function updateRow(index: number, field: 'purchaseOrder' | 'noOfCarton', event: Event): void {
  const target = event.target as HTMLInputElement
  const rows = draftRows.value.map((row, rowIndex) => rowIndex === index
    ? { ...row, [field]: target.value, issues: row.issues.map((item) => ({ ...item })) }
    : { ...row, issues: row.issues.map((item) => ({ ...item })) })
  draftRows.value = recalculateSamplePdfRows(rows)
}

function requestClose(): void {
  if (!props.busy) emit('close')
}

function confirmRows(): void {
  if (props.busy || !canConfirm.value) return
  emit('confirm', draftRows.value.map((row) => ({
    ...row,
    issues: row.issues.map((item) => ({ ...item })),
  })))
}

function isBatchStart(row: SamplePdfSummaryRow): boolean {
  return Boolean(String(row.noOfCarton || '').trim())
}

function rowHasError(row: SamplePdfSummaryRow): boolean {
  return row.issues.some((item) => item.severity === 'error')
}

function fieldHasError(row: SamplePdfSummaryRow, field: string): boolean {
  return row.issues.some((item) => item.severity === 'error' && item.field === field)
}

function sourceIndex(sourceId: string): number {
  const index = props.sources.findIndex((source) => source.sourceId === sourceId)
  return index >= 0 ? index + 1 : 0
}

function handleKeydown(event: KeyboardEvent): void {
  if (props.open && event.key === 'Escape') requestClose()
}
</script>

<style scoped lang="scss">
.spr-overlay {
  position: fixed;
  inset: 0;
  z-index: 2400;
  display: grid;
  place-items: center;
  padding: 24px;
  background: rgba(15, 23, 42, .56);
  backdrop-filter: blur(7px);
}

.spr-dialog {
  width: min(1180px, calc(100vw - 48px));
  max-height: min(860px, calc(100vh - 48px));
  display: flex;
  flex-direction: column;
  overflow: hidden;
  border: 1px solid rgba(148, 163, 184, .32);
  border-radius: 20px;
  background: #f8fbff;
  color: #172033;
  box-shadow: 0 32px 90px rgba(15, 23, 42, .28);
  outline: none;
}

.spr-header {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto auto;
  align-items: center;
  gap: 14px;
  padding: 20px 22px 18px;
  border-bottom: 1px solid #dfe9f5;
  background: #fff;
}

.spr-header__mark {
  width: 46px;
  height: 46px;
  display: grid;
  place-items: center;
  border-radius: 14px;
  background: linear-gradient(145deg, #075e8f, #0ea5e9);
  color: #fff;
  box-shadow: 0 8px 20px rgba(14, 165, 233, .22);
}

.spr-header__copy {
  min-width: 0;

  h2 {
    margin: 1px 0 2px;
    font-size: 20px;
    line-height: 1.2;
    letter-spacing: -.02em;
  }

  p {
    margin: 0;
    color: #64748b;
    font-size: 12px;
  }
}

.spr-kicker {
  color: #0284c7;
  font-family: 'Cascadia Code', Consolas, monospace;
  font-size: 10px;
  font-weight: 800;
  letter-spacing: .08em;
  text-transform: uppercase;
}

.spr-metrics {
  display: flex;
  gap: 6px;

  span {
    padding: 7px 10px;
    border: 1px solid #dce7f2;
    border-radius: 9px;
    background: #f8fafc;
    color: #64748b;
    font-size: 10px;
    white-space: nowrap;
  }

  b {
    color: #172033;
    font-family: 'Cascadia Code', Consolas, monospace;
    font-size: 13px;
  }

  .spr-metrics__batch {
    border-color: #a7f3d0;
    background: #ecfdf5;
    color: #047857;

    b { color: #047857; }
  }
}

.spr-close {
  width: 34px;
  height: 34px;
  display: grid;
  place-items: center;
  border: 0;
  border-radius: 10px;
  background: #f1f5f9;
  color: #64748b;
  cursor: pointer;

  &:hover:not(:disabled) { background: #e2e8f0; color: #0f172a; }
  &:disabled { opacity: .45; cursor: not-allowed; }
}

.spr-rule,
.spr-notice {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 14px 18px 0;
  padding: 9px 12px;
  border-radius: 10px;
  font-size: 11px;
}

.spr-total-mismatches {
  display: grid;
  gap: 2px;

  span { font-weight: 500; }
}

.spr-rule {
  border: 1px dashed #93c5fd;
  background: #eff6ff;
  color: #1e40af;

  strong { color: #0f4e78; }
}

.spr-notice {
  margin-top: 8px;
  border: 1px solid;
  font-weight: 650;

  &--error { border-color: #fecaca; background: #fef2f2; color: #b91c1c; }
  &--warning { border-color: #fed7aa; background: #fff7ed; color: #c2410c; }
  &--success { border-color: #bbf7d0; background: #f0fdf4; color: #047857; }
}

.spr-table-wrap {
  min-height: 260px;
  margin: 12px 18px 0;
  overflow: auto;
  border: 1px solid #dce7f2;
  border-radius: 12px;
  background: #fff;
}

.spr-table {
  width: 100%;
  border-collapse: separate;
  border-spacing: 0;
  table-layout: fixed;
  font-size: 11px;

  th {
    position: sticky;
    top: 0;
    z-index: 2;
    padding: 10px 12px;
    border-bottom: 1px solid #dce7f2;
    background: #edf4fb;
    color: #496075;
    text-align: left;
    font-size: 10px;
    font-weight: 800;
    letter-spacing: .02em;
  }

  td {
    padding: 9px 12px;
    border-bottom: 1px solid #edf2f7;
    background: #fff;
    vertical-align: middle;
  }

  th:nth-child(2) { width: 21%; }
  th:nth-child(3) { width: 20%; }
  th:nth-child(4) { width: 21%; }
  th:nth-child(5) { width: 18%; }
}

.spr-col-seq { width: 42px; }
.spr-seq {
  color: #94a3b8;
  font-family: 'Cascadia Code', Consolas, monospace;
  text-align: center;
}

.spr-row--batch td {
  background: linear-gradient(90deg, rgba(236, 253, 245, .95), #fff 28%);
}

.spr-row--batch td:first-child {
  border-left: 4px solid #10b981;
  padding-left: 8px;
}

.spr-row--error td { background-color: #fffafa; }

.spr-source {
  min-width: 0;
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  gap: 2px 6px;
  align-items: center;

  strong {
    overflow: hidden;
    color: #334155;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  small { grid-column: 2; color: #94a3b8; }
}

.spr-source__index {
  grid-row: 1 / span 2;
  padding: 4px 6px;
  border-radius: 6px;
  background: #e0f2fe;
  color: #0369a1;
  font-family: 'Cascadia Code', Consolas, monospace;
  font-size: 9px;
  font-weight: 800;
}

.spr-input {
  width: 100%;
  height: 34px;
  box-sizing: border-box;
  border: 1px solid #cbd5e1;
  border-radius: 8px;
  background: #fff;
  color: #172033;
  font-family: 'Cascadia Code', Consolas, monospace;
  font-size: 12px;
  font-weight: 700;
  outline: none;
  padding: 0 10px;
  transition: border-color .16s, box-shadow .16s;

  &:focus {
    border-color: #0ea5e9;
    box-shadow: 0 0 0 3px rgba(14, 165, 233, .14);
  }

  &--error { border-color: #f87171; background: #fff7f7; }
  &::placeholder { color: #a7b2c1; font-family: inherit; font-size: 10px; font-weight: 500; }
}

.spr-equipment {
  display: flex;
  align-items: stretch;
  gap: 8px;

  div { display: flex; flex-direction: column; }
  small { color: #64748b; font-size: 9px; }
  strong { color: #047857; font-family: 'Cascadia Code', Consolas, monospace; font-size: 14px; }
  &--empty strong { color: #dc2626; }
}

.spr-equipment__rail {
  width: 4px;
  border-radius: 99px;
  background: #10b981;
}

.spr-equipment--empty .spr-equipment__rail { background: #ef4444; }

.spr-carton-cell {
  display: flex;
  align-items: center;
  gap: 6px;
}

.spr-input--carton { min-width: 80px; }

.spr-batch-flag {
  padding: 3px 6px;
  border-radius: 6px;
  background: #d1fae5;
  color: #047857;
  font-size: 9px;
  font-weight: 800;
  white-space: nowrap;
}

.spr-issues-row td {
  padding-top: 0;
  background: #fff;
}

.spr-issues { display: flex; flex-wrap: wrap; gap: 5px; }
.spr-issue {
  padding: 3px 7px;
  border-radius: 6px;
  font-size: 9px;
  line-height: 1.4;

  &--error { background: #fee2e2; color: #b91c1c; }
  &--warning { background: #ffedd5; color: #c2410c; }
}

.spr-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 16px 20px;
  border-top: 1px solid #dfe9f5;
  background: #fff;
}

.spr-footer__note {
  display: flex;
  align-items: center;
  gap: 7px;
  max-width: 610px;
  color: #64748b;
  font-size: 10px;
  line-height: 1.45;
}

.spr-footer__actions { display: flex; gap: 8px; }
.spr-button {
  height: 38px;
  padding: 0 15px;
  border: 1px solid #d6e0eb;
  border-radius: 10px;
  background: #fff;
  color: #475569;
  font-size: 12px;
  font-weight: 700;
  cursor: pointer;

  &:hover:not(:disabled) { border-color: #aebdcb; background: #f8fafc; }
  &:disabled { opacity: .4; cursor: not-allowed; }

  &--primary {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    border-color: transparent;
    background: linear-gradient(135deg, #0284c7, #059669);
    color: #fff;
    box-shadow: 0 5px 16px rgba(2, 132, 199, .2);
  }

  &--primary:hover:not(:disabled) { background: linear-gradient(135deg, #0369a1, #047857); }
}

.spr-spin { animation: spr-spin .8s linear infinite; }
.spr-fade-enter-active, .spr-fade-leave-active { transition: opacity .2s ease; }
.spr-fade-enter-from, .spr-fade-leave-to { opacity: 0; }

@keyframes spr-spin { to { transform: rotate(360deg); } }

@media (max-width: 820px) {
  .spr-overlay { padding: 0; }
  .spr-dialog { width: 100vw; max-height: 100vh; height: 100vh; border-radius: 0; }
  .spr-header { grid-template-columns: auto minmax(0, 1fr) auto; }
  .spr-metrics { grid-column: 1 / -1; padding-left: 60px; }
  .spr-table { min-width: 850px; }
  .spr-footer { align-items: stretch; flex-direction: column; }
  .spr-footer__actions { justify-content: flex-end; }
}

@media (prefers-reduced-motion: reduce) {
  .spr-fade-enter-active, .spr-fade-leave-active { transition: none; }
}
</style>
