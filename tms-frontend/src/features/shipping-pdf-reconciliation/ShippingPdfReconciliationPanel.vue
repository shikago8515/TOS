<template>
  <button class="spr-trigger" type="button" @click="openDialog">
    <AppIcon :name="running ? 'loader' : 'shield-check'" :class="{ 'spr-spin': running }" />
    {{ text('PDF 结果核对') }}
    <span v-if="result" class="spr-trigger__status" :class="{ 'spr-trigger__status--warn': result.summary.failed_count > 0 }">
      <template v-if="result.summary.failed_count > 0">{{ result.summary.failed_count }}</template>
      <AppIcon v-else name="check-circle" />
    </span>
  </button>

  <Teleport to="body">
    <Transition name="spr-modal">
      <div v-if="dialogOpen" class="spr-modal-backdrop" @click.self="closeDialog">
        <section
          class="spr-card"
          role="dialog"
          aria-modal="true"
          aria-labelledby="shipping-pdf-reconciliation-title"
        >
          <header class="spr-card__header">
            <div class="spr-card__icon"><AppIcon name="shield-check" /></div>
            <div class="spr-card__title">
              <strong id="shipping-pdf-reconciliation-title">{{ text('PDF 结果核对') }}</strong>
              <small>{{ text('按 Invoice Number 核对数量、箱数、Shipment Number 与日期') }}</small>
            </div>
            <span class="spr-card__mode" :class="`spr-card__mode--${lastTriggerMode}`">
              {{ lastTriggerMode === 'automatic' ? text('自动核对') : text('手工核对') }}
            </span>
            <button
              class="spr-card__close"
              type="button"
              :disabled="running"
              :aria-label="text('关闭')"
              @click="closeDialog"
            >
              <AppIcon name="stop-circle" />
            </button>
          </header>

    <div class="spr-flow" aria-label="PDF 核对流程">
      <div class="spr-flow__step" :class="{ 'spr-flow__step--active': phase === 'preparing' }">
        <span>1</span>{{ text('准备文件') }}
      </div>
      <div class="spr-flow__line" />
      <div class="spr-flow__step" :class="{ 'spr-flow__step--active': phase === 'processing' }">
        <span>2</span>{{ text('识别并核对') }}
      </div>
      <div class="spr-flow__line" />
      <div class="spr-flow__step" :class="{ 'spr-flow__step--active': phase === 'completed' }">
        <span>3</span>{{ text('生成结果 Excel') }}
      </div>
    </div>

    <div class="spr-upload-grid">
      <button
        class="spr-file"
        :class="{ 'spr-file--dragging': excelDragging, 'spr-file--selected': manualExcelFile }"
        type="button"
        :disabled="running"
        @click="excelInput?.click()"
        @dragenter.prevent="handleExcelDragEnter"
        @dragover.prevent
        @dragleave.prevent="handleExcelDragLeave"
        @drop.prevent.stop="handleExcelDrop"
      >
        <input
          ref="excelInput"
          type="file"
          accept=".xls,.xlsx,.xlsm"
          @change="handleExcelChange"
        />
        <AppIcon name="upload" />
        <span>
          <strong>{{ text('上传核对 Excel') }}</strong>
          <small>{{ manualExcelFile?.name || text('点击或拖入 Excel 文件') }}</small>
        </span>
      </button>
      <button
        class="spr-file"
        :class="{ 'spr-file--dragging': pdfDragging, 'spr-file--selected': manualPdfFiles.length > 0 }"
        type="button"
        :disabled="running"
        @click="pdfInput?.click()"
        @dragenter.prevent="handlePdfDragEnter"
        @dragover.prevent
        @dragleave.prevent="handlePdfDragLeave"
        @drop.prevent.stop="handlePdfDrop"
      >
        <input ref="pdfInput" type="file" accept=".pdf" multiple @change="handlePdfChange" />
        <AppIcon name="upload" />
        <span>
          <strong>{{ text('上传 Packing List PDF（可多选）') }}</strong>
          <small>
            {{ manualPdfFiles.length
              ? text(`已选择 ${manualPdfFiles.length} 份 Packing List PDF`)
              : text('点击或拖入一份或多份 Packing List PDF')
            }}
          </small>
        </span>
      </button>
    </div>

    <p class="spr-upload-guidance">
      {{ text('Packing List PDF 需包含 Shipment Number、Invoice Number、Total Quantity、Total Cartons 与 Ex-Factory Date；请勿上传 TC INV 或 Commercial Invoice。') }}
    </p>

    <div v-if="manualPdfFiles.length" class="spr-pdf-list">
      <div class="spr-pdf-list__header">
        <span>{{ text('已选文件') }}</span>
        <strong>{{ manualPdfFiles.length }} {{ text('个 PDF') }}</strong>
      </div>
      <div class="spr-pdf-list__scroll">
        <div v-for="(file, index) in manualPdfFiles" :key="pdfFileKey(file)" class="spr-pdf-file">
          <AppIcon name="files" />
          <div>
            <strong>{{ file.name }}</strong>
            <small>{{ formatFileSize(file.size) }}</small>
          </div>
          <button
            type="button"
            :disabled="running"
            :aria-label="`${text('移除文件')} ${file.name}`"
            @click="removeManualPdf(index)"
          >
            <AppIcon name="stop-circle" />
          </button>
        </div>
      </div>
    </div>

    <div class="spr-actions">
      <div class="spr-source">
        <span>{{ text('当前核对材料') }}</span>
        <strong>{{ activeExcelName || text('尚未选择 Excel') }}</strong>
        <small>{{ text(`${activePdfCount} 份 Packing List PDF`) }}</small>
      </div>
      <button
        class="spr-run"
        type="button"
        :disabled="running || !manualExcelFile || manualPdfFiles.length === 0"
        @click="runManual"
      >
        <AppIcon :name="running ? 'loader' : 'play-circle'" :class="{ 'spr-spin': running }" />
        {{ running ? text('正在核对...') : text('开始手工核对') }}
      </button>
    </div>

    <div v-if="running || progress > 0" class="spr-progress">
      <div class="spr-progress__head">
        <span>{{ statusMessage }}</span>
        <strong>{{ progress }}%</strong>
      </div>
      <div class="spr-progress__track">
        <span :style="{ width: `${progress}%` }" />
      </div>
    </div>

    <div v-if="errorMessage" class="spr-notice spr-notice--error">
      <AppIcon name="alert-circle" />
      <span>{{ errorMessage }}</span>
    </div>

    <div v-if="result" class="spr-result" :class="{ 'spr-result--warning': result.summary.failed_count > 0 }">
      <div class="spr-result__headline">
        <AppIcon :name="result.summary.failed_count > 0 ? 'alert-circle' : 'check-circle'" />
        <div>
          <strong>
            {{ result.summary.failed_count > 0 ? text('核对完成，发现异常') : text('核对完成，全部通过') }}
          </strong>
          <small>{{ result.message }}</small>
        </div>
        <button
          v-if="result.downloadUrl"
          class="spr-download"
          type="button"
          :disabled="resultDownloading"
          @click="downloadResult"
        >
          <AppIcon :name="resultDownloading ? 'loader' : 'download'" :class="{ 'spr-spin': resultDownloading }" />
          {{ resultDownloading ? text('正在下载...') : text('下载核对结果 Excel') }}
        </button>
      </div>
      <div class="spr-metrics">
        <div><span>{{ text('Excel Invoice') }}</span><strong>{{ result.summary.excel_invoice_count }}</strong></div>
        <div><span>{{ text('已匹配') }}</span><strong>{{ result.summary.matched_count }}</strong></div>
        <div class="spr-metric--pass"><span>{{ text('通过') }}</span><strong>{{ result.summary.passed_count }}</strong></div>
        <div class="spr-metric--fail"><span>{{ text('异常') }}</span><strong>{{ result.summary.failed_count }}</strong></div>
      </div>
      <div v-if="exceptionRows.length" class="spr-exceptions">
        <div class="spr-exceptions__header">
          <strong>{{ text('异常 Invoice') }}</strong>
          <span>{{ text(`共 ${result.summary.failed_count} 条`) }}</span>
        </div>
        <div v-for="row in exceptionRows" :key="`${row.invoice_number}-${row.pdf_file}`" class="spr-exception">
          <AppIcon name="alert-circle" />
          <div>
            <strong>{{ text('Invoice Number') }}：{{ row.invoice_number || text('未识别') }}</strong>
            <span>{{ row.errors.join('；') }}</span>
          </div>
        </div>
        <small v-if="result.summary.failed_count > exceptionRows.length" class="spr-exceptions__more">
          {{ text('其余异常请在结果 Excel 的“异常清单”中查看。') }}
        </small>
      </div>
    </div>
        </section>
      </div>
    </Transition>
  </Teleport>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useAppLanguage } from '../../shared/i18n/appLanguage'
import AppIcon from '../../shared/ui/AppIcon.vue'
import {
  downloadShippingPdfReconciliationResult,
  processShippingPdfReconciliation,
} from './shippingPdfReconciliationApi'
import type {
  AutomaticShippingPdfReconciliationInput,
  AutomaticShippingPdfReconciliationPreparation,
  ShippingPdfReconciliationOutcome,
  ShippingPdfReconciliationSourceModuleId,
  ShippingPdfReconciliationTriggerMode,
} from './shippingPdfReconciliationTypes'

const props = defineProps<{
  sourceModuleId: ShippingPdfReconciliationSourceModuleId
}>()

const { text } = useAppLanguage()
const excelInput = ref<HTMLInputElement | null>(null)
const pdfInput = ref<HTMLInputElement | null>(null)
const manualExcelFile = ref<File | null>(null)
const manualPdfFiles = ref<File[]>([])
const running = ref(false)
const progress = ref(0)
const phase = ref<'idle' | 'preparing' | 'processing' | 'completed'>('idle')
const statusMessage = ref('')
const errorMessage = ref('')
const result = ref<ShippingPdfReconciliationOutcome | null>(null)
const resultDownloading = ref(false)
const lastTriggerMode = ref<ShippingPdfReconciliationTriggerMode>('manual')
const activeExcelName = ref('')
const activePdfCount = ref(0)
const dialogOpen = ref(false)
const excelDragging = ref(false)
const pdfDragging = ref(false)
let progressTimer: number | null = null
let automaticPreparationActive = false
let lastBackendBaseUrl = ''
let excelDragDepth = 0
let pdfDragDepth = 0

const exceptionRows = computed(() => (
  result.value?.rows.filter((row) => !row.overall_passed).slice(0, 8) || []
))

onMounted(() => window.addEventListener('keydown', handleWindowKeydown))
onBeforeUnmount(() => {
  stopProgressTimer()
  window.removeEventListener('keydown', handleWindowKeydown)
})

function openDialog(): void {
  dialogOpen.value = true
}

function closeDialog(): void {
  if (!running.value) dialogOpen.value = false
}

function handleWindowKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') closeDialog()
}

function handleExcelChange(event: Event): void {
  const input = event.target as HTMLInputElement
  selectManualExcel(Array.from(input.files || []))
  input.value = ''
}

function handlePdfChange(event: Event): void {
  const input = event.target as HTMLInputElement
  appendManualPdfs(Array.from(input.files || []))
  input.value = ''
}

function handleExcelDragEnter(): void {
  excelDragDepth += 1
  excelDragging.value = true
}

function handleExcelDragLeave(): void {
  excelDragDepth = Math.max(0, excelDragDepth - 1)
  excelDragging.value = excelDragDepth > 0
}

function handleExcelDrop(event: DragEvent): void {
  excelDragDepth = 0
  excelDragging.value = false
  selectManualExcel(Array.from(event.dataTransfer?.files || []))
}

function handlePdfDragEnter(): void {
  pdfDragDepth += 1
  pdfDragging.value = true
}

function handlePdfDragLeave(): void {
  pdfDragDepth = Math.max(0, pdfDragDepth - 1)
  pdfDragging.value = pdfDragDepth > 0
}

function handlePdfDrop(event: DragEvent): void {
  pdfDragDepth = 0
  pdfDragging.value = false
  appendManualPdfs(Array.from(event.dataTransfer?.files || []))
}

function selectManualExcel(files: File[]): void {
  const file = files.find((item) => /\.(xls|xlsx|xlsm)$/i.test(item.name)) || null
  if (!file) return
  manualExcelFile.value = file
  activeExcelName.value = file.name
}

function appendManualPdfs(files: File[]): void {
  const merged = new Map(manualPdfFiles.value.map((file) => [pdfFileKey(file), file]))
  files
    .filter((file) => /\.pdf$/i.test(file.name))
    .forEach((file) => merged.set(pdfFileKey(file), file))
  manualPdfFiles.value = Array.from(merged.values())
  activePdfCount.value = manualPdfFiles.value.length
}

function removeManualPdf(index: number): void {
  manualPdfFiles.value = manualPdfFiles.value.filter((_, fileIndex) => fileIndex !== index)
  activePdfCount.value = manualPdfFiles.value.length
}

function pdfFileKey(file: File): string {
  return `${file.name.toLowerCase()}-${file.size}-${file.lastModified}`
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

async function runManual(): Promise<void> {
  if (!manualExcelFile.value || manualPdfFiles.value.length === 0) return
  try {
    await execute({
      excelFile: manualExcelFile.value,
      pdfFiles: manualPdfFiles.value,
    }, 'manual')
  } catch {
    // 错误已经在面板内展示；手工点击不再向浏览器抛出未处理 Promise。
  }
}

async function runAutomatic(
  input: AutomaticShippingPdfReconciliationInput,
): Promise<ShippingPdfReconciliationOutcome> {
  return execute(input, 'automatic')
}

function beginAutomaticPreparation(
  input: AutomaticShippingPdfReconciliationPreparation,
): void {
  if (running.value) throw new Error('PDF 结果核对正在执行，请稍后。')
  dialogOpen.value = true
  running.value = true
  automaticPreparationActive = true
  lastTriggerMode.value = 'automatic'
  activeExcelName.value = input.excelName
  activePdfCount.value = Math.max(0, Number(input.pdfCount || 0))
  result.value = null
  errorMessage.value = ''
  phase.value = 'preparing'
  progress.value = 4
  statusMessage.value = text('自动化执行完成，正在核对结果，请稍后。')
  startProgressTimer()
}

function failAutomaticPreparation(message: string): void {
  if (!automaticPreparationActive) return
  stopProgressTimer()
  automaticPreparationActive = false
  running.value = false
  phase.value = 'idle'
  progress.value = 0
  errorMessage.value = message || text('PDF 结果核对失败，请稍后重试。')
}

async function execute(
  input: AutomaticShippingPdfReconciliationInput,
  triggerMode: ShippingPdfReconciliationTriggerMode,
): Promise<ShippingPdfReconciliationOutcome> {
  const continuesAutomaticPreparation = triggerMode === 'automatic' && automaticPreparationActive
  if (running.value && !continuesAutomaticPreparation) {
    throw new Error('PDF 结果核对正在执行，请稍后。')
  }
  automaticPreparationActive = false
  dialogOpen.value = true
  running.value = true
  lastTriggerMode.value = triggerMode
  activeExcelName.value = input.excelFile.name
  activePdfCount.value = input.pdfFiles.length
  result.value = null
  lastBackendBaseUrl = input.backendBaseUrl || ''
  errorMessage.value = ''
  phase.value = 'preparing'
  progress.value = Math.max(progress.value, 8)
  statusMessage.value = triggerMode === 'automatic'
    ? text('自动化执行完成，正在核对结果，请稍后。')
    : text('正在准备 Excel 和 PDF。')
  startProgressTimer()

  try {
    const outcome = await processShippingPdfReconciliation({
      ...input,
      sourceModuleId: props.sourceModuleId,
      triggerMode,
      onUploadProgress: (percentage) => {
        phase.value = percentage >= 100 ? 'processing' : 'preparing'
        progress.value = Math.max(progress.value, Math.min(48, 10 + Math.round(percentage * 0.38)))
        statusMessage.value = percentage >= 100
          ? text('正在识别 PDF 并核对 Invoice 数据。')
          : text('正在上传核对材料。')
      },
    })
    stopProgressTimer()
    phase.value = 'completed'
    progress.value = 100
    statusMessage.value = text('核对完成，结果 Excel 已生成。')
    result.value = outcome
    return outcome
  } catch (error) {
    stopProgressTimer()
    phase.value = 'idle'
    progress.value = 0
    errorMessage.value = error instanceof Error && error.message
      ? error.message
      : text('PDF 结果核对失败，请稍后重试。')
    throw error
  } finally {
    automaticPreparationActive = false
    running.value = false
  }
}

async function downloadResult(): Promise<void> {
  if (!result.value || resultDownloading.value) return
  resultDownloading.value = true
  errorMessage.value = ''
  try {
    await downloadShippingPdfReconciliationResult(result.value, lastBackendBaseUrl)
  } catch (error) {
    errorMessage.value = error instanceof Error && error.message
      ? error.message
      : text('核对结果下载失败，请稍后重试。')
  } finally {
    resultDownloading.value = false
  }
}

function startProgressTimer(): void {
  stopProgressTimer()
  progressTimer = window.setInterval(() => {
    if (progress.value < 92) progress.value += progress.value < 60 ? 2 : 1
    if (progress.value >= 48) {
      phase.value = 'processing'
      statusMessage.value = text('正在识别 PDF 并核对 Invoice 数据。')
    }
  }, 650)
}

function stopProgressTimer(): void {
  if (progressTimer !== null) window.clearInterval(progressTimer)
  progressTimer = null
}

defineExpose({ beginAutomaticPreparation, failAutomaticPreparation, runAutomatic })
</script>

<style scoped lang="scss">
.spr-trigger {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  min-height: 34px;
  padding: 0 12px;
  border: 1px solid #002fa7;
  border-radius: 4px;
  color: #002fa7;
  background: #fff;
  font: 700 11px/1 "Helvetica Neue", Arial, sans-serif;
  cursor: pointer;
  white-space: nowrap;
  transition: color .16s ease, background .16s ease;
  &:hover { color: #fff; background: #002fa7; }
}

.spr-trigger__status {
  display: grid;
  min-width: 18px;
  height: 18px;
  padding: 0 4px;
  place-items: center;
  border-radius: 2px;
  color: #fff;
  background: #00843d;
  font-size: 9px;
  font-variant-numeric: tabular-nums;
  &--warn { background: #c1121f; }
}

.spr-modal-backdrop {
  position: fixed;
  inset: 0;
  z-index: 2600;
  display: grid;
  overflow: auto;
  padding: 24px;
  place-items: center;
  background: rgba(15, 23, 42, .58);
  backdrop-filter: blur(2px);
}

.spr-card {
  --spr-blue: #002fa7;
  --spr-green: #00843d;
  --spr-red: #c1121f;
  --spr-border: #d9dde5;
  width: min(1040px, 100%);
  max-height: calc(100vh - 48px);
  background: #fff;
  border: 1px solid var(--spr-border);
  border-top: 4px solid var(--spr-blue);
  border-radius: 2px;
  box-shadow: 0 24px 70px rgba(15, 23, 42, .3);
  overflow-x: hidden;
  overflow-y: auto;
  font-family: "Helvetica Neue", Arial, sans-serif;
}

.spr-card__header {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 15px 20px;
  border-bottom: 1px solid #f1f5f9;
}

.spr-card__icon {
  width: 38px;
  height: 38px;
  border-radius: 2px;
  display: grid;
  place-items: center;
  color: #fff;
  background: var(--spr-blue);
}

.spr-card__title {
  display: flex;
  flex: 1;
  min-width: 0;
  flex-direction: column;
  gap: 2px;
  strong { font-size: 13px; color: #1e293b; }
  small { font-size: 10px; color: #7c8db5; }
}

.spr-card__mode {
  padding: 5px 9px;
  border-radius: 2px;
  font-size: 10px;
  font-weight: 700;
  color: #002fa7;
  background: #eef3ff;
  &--automatic { color: #006b35; background: #e8f5ed; }
}

.spr-card__close {
  width: 32px;
  height: 32px;
  display: grid;
  flex: 0 0 auto;
  padding: 0;
  place-items: center;
  border: 1px solid #d9dde5;
  border-radius: 2px;
  color: #64748b;
  background: #fff;
  cursor: pointer;
  &:hover:not(:disabled) { color: #002fa7; border-color: #002fa7; }
  &:disabled { cursor: not-allowed; opacity: .4; }
}

.spr-flow {
  display: flex;
  align-items: center;
  padding: 13px 20px;
  background: #f8fafc;
  border-bottom: 1px solid #f1f5f9;
}

.spr-flow__step {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 10px;
  color: #94a3b8;
  white-space: nowrap;
  span {
    width: 20px;
    height: 20px;
    display: grid;
    place-items: center;
    border-radius: 50%;
    background: #e2e8f0;
    font-size: 9px;
    font-weight: 800;
  }
  &--active { color: #047857; font-weight: 700; }
  &--active span { color: #fff; background: var(--spr-green); }
}

.spr-flow__line { height: 1px; flex: 1; margin: 0 10px; background: #dbe4ee; }

.spr-upload-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
  padding: 15px 20px 10px;
}

.spr-upload-guidance {
  margin: 0 20px 12px;
  color: #64748b;
  font-size: 9px;
  line-height: 1.5;
}

.spr-file {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  padding: 12px;
  border: 1px dashed #bfdbfe;
  border-radius: 2px;
  color: #002fa7;
  background: #f7f7f8;
  cursor: pointer;
  text-align: left;
  transition: border-color .18s ease, background .18s ease;
  input { display: none; }
  > :deep(.app-icon) { flex: 0 0 auto; font-size: 17px; }
  span { display: flex; min-width: 0; flex-direction: column; gap: 2px; }
  strong { font-size: 11px; color: #334155; }
  small { overflow: hidden; font-size: 9px; color: #7c8db5; text-overflow: ellipsis; white-space: nowrap; }
  &:hover:not(:disabled) { border-color: var(--spr-blue); background: #eff6ff; }
  &--dragging { border-color: var(--spr-blue); border-style: solid; background: #eaf0ff; }
  &--selected { border-color: #8ea8e8; }
  &:disabled { cursor: not-allowed; opacity: .6; }
}

.spr-pdf-list {
  margin: 0 20px 14px;
  border: 1px solid #d9dde5;
  background: #f7f7f8;
}

.spr-pdf-list__header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  min-height: 34px;
  padding: 0 11px;
  border-bottom: 1px solid #d9dde5;
  color: #475569;
  font-size: 10px;
  strong { color: #002fa7; font-variant-numeric: tabular-nums; }
}

.spr-pdf-list__scroll {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 1px;
  max-height: 178px;
  overflow-y: auto;
  background: #d9dde5;
}

.spr-pdf-file {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: center;
  gap: 8px;
  min-height: 52px;
  padding: 7px 9px;
  color: #002fa7;
  background: #fff;
  > :deep(.app-icon) { font-size: 16px; }
  > div { display: flex; min-width: 0; flex-direction: column; gap: 2px; }
  strong { overflow: hidden; color: #334155; font-size: 10px; text-overflow: ellipsis; white-space: nowrap; }
  small { color: #7c8db5; font-size: 9px; font-variant-numeric: tabular-nums; }
  button {
    width: 28px;
    height: 28px;
    display: grid;
    padding: 0;
    place-items: center;
    border: 1px solid transparent;
    color: #94a3b8;
    background: transparent;
    cursor: pointer;
    &:hover:not(:disabled) { color: var(--spr-red); border-color: #fecaca; background: #fff1f2; }
    &:disabled { cursor: not-allowed; opacity: .4; }
  }
}

.spr-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 0 20px 15px;
}

.spr-source {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: center;
  gap: 7px;
  min-width: 0;
  font-size: 9px;
  color: #94a3b8;
  strong { overflow: hidden; color: #475569; text-overflow: ellipsis; white-space: nowrap; }
  small { color: #64748b; }
}

.spr-run,
.spr-download {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-height: 34px;
  padding: 0 13px;
  border: 0;
  border-radius: 2px;
  color: #fff;
  background: var(--spr-green);
  font-size: 10px;
  font-weight: 700;
  text-decoration: none;
  cursor: pointer;
  white-space: nowrap;
  &:disabled { cursor: not-allowed; opacity: .45; }
}

.spr-progress { padding: 0 20px 15px; }
.spr-progress__head {
  display: flex;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 7px;
  font-size: 10px;
  color: #475569;
  strong { color: #047857; font-variant-numeric: tabular-nums; }
}
.spr-progress__track {
  height: 7px;
  overflow: hidden;
  border-radius: 0;
  background: #e2e8f0;
  span {
    display: block;
    height: 100%;
    border-radius: inherit;
    background: var(--spr-blue);
    transition: width .35s ease;
  }
}

.spr-notice {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0 20px 15px;
  padding: 10px 12px;
  border-radius: 2px;
  font-size: 10px;
  &--error { color: #991b1b; border: 1px solid #fecaca; background: #fef2f2; }
}

.spr-result { padding: 14px 20px 18px; border-top: 1px solid #d1fae5; background: #f0fdf4; }
.spr-result--warning { border-top-color: #fde68a; background: #fffbeb; }
.spr-result__headline {
  display: flex;
  align-items: center;
  gap: 9px;
  color: #047857;
  > :deep(.app-icon) { flex: 0 0 auto; font-size: 18px; }
  > div { display: flex; min-width: 0; flex: 1; flex-direction: column; gap: 2px; }
  strong { font-size: 12px; }
  small { font-size: 9px; color: #64748b; }
}
.spr-result--warning .spr-result__headline { color: #b45309; }

.spr-metrics {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 8px;
  margin-top: 12px;
  div { padding: 9px 10px; border: 1px solid #dbe4ee; border-radius: 2px; background: rgba(255,255,255,.8); }
  span { display: block; font-size: 9px; color: #7c8db5; }
  strong { display: block; margin-top: 2px; font-size: 16px; color: #334155; font-variant-numeric: tabular-nums; }
  .spr-metric--pass strong { color: #047857; }
  .spr-metric--fail strong { color: #b91c1c; }
}

.spr-exceptions { display: flex; flex-direction: column; gap: 7px; margin-top: 12px; }
.spr-exceptions__header { display: flex; justify-content: space-between; font-size: 10px; color: #92400e; }
.spr-exception {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 9px 10px;
  border: 1px solid #fecaca;
  border-radius: 2px;
  color: #b91c1c;
  background: #fff;
  > :deep(.app-icon) { flex: 0 0 auto; margin-top: 1px; }
  div { display: flex; min-width: 0; flex-direction: column; gap: 2px; }
  strong { font-size: 10px; }
  span { font-size: 9px; line-height: 1.45; color: #7f1d1d; overflow-wrap: anywhere; }
}
.spr-exceptions__more { font-size: 9px; color: #92400e; }

.spr-spin { animation: spr-spin .8s linear infinite; }
@keyframes spr-spin { to { transform: rotate(360deg); } }

.spr-modal-enter-active,
.spr-modal-leave-active { transition: opacity .18s ease; }
.spr-modal-enter-active .spr-card,
.spr-modal-leave-active .spr-card { transition: transform .18s ease, opacity .18s ease; }
.spr-modal-enter-from,
.spr-modal-leave-to { opacity: 0; }
.spr-modal-enter-from .spr-card,
.spr-modal-leave-to .spr-card { opacity: 0; transform: translateY(12px); }

@media (max-width: 760px) {
  .spr-modal-backdrop { padding: 10px; place-items: start center; }
  .spr-card { max-height: calc(100vh - 20px); }
  .spr-card__header { align-items: flex-start; flex-wrap: wrap; }
  .spr-card__mode { margin-left: 48px; }
  .spr-upload-grid { grid-template-columns: 1fr; }
  .spr-pdf-list__scroll { grid-template-columns: 1fr; }
  .spr-actions { align-items: stretch; flex-direction: column; }
  .spr-run { width: 100%; }
  .spr-metrics { grid-template-columns: repeat(2, 1fr); }
  .spr-result__headline { align-items: flex-start; flex-wrap: wrap; }
  .spr-download { width: 100%; }
}
</style>
