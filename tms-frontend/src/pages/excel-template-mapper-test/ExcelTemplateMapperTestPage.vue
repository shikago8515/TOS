<template>
  <div class="excel-processing-page">
    <nav class="excel-mode-switch" aria-label="Excel 处理模式">
      <button
        type="button"
        :class="{ 'is-active': activeMode === 'smart' }"
        :aria-pressed="activeMode === 'smart'"
        @click="activeMode = 'smart'"
      >
        智能处理
      </button>
      <button
        type="button"
        :class="{ 'is-active': activeMode === 'mapping' }"
        :aria-pressed="activeMode === 'mapping'"
        @click="activeMode = 'mapping'"
      >
        模板映射
      </button>
    </nav>

    <ExcelSmartProcessPanel v-show="activeMode === 'smart'" />

    <div v-show="activeMode === 'mapping'">
      <ExcelProcessPageShell
        title="通用 Excel 处理"
        subtitle="模板映射模式：上传源文件，选择或上传标准模板，确认字段映射后生成结果。"
        :stats="pageStats"
        :toolbar-status="toolbarStatus"
        :actions="toolbarActions"
      >
    <ExcelResultNotice
      :visible="Boolean(noticeMessage)"
      :tone="messageTone"
      :message="noticeMessage"
    />

    <div class="jane-grid">
      <div class="jane-main">
        <ExcelUploadSection
          :fields="uploadFields"
          :processing="processing || inspecting"
          :progress="progress"
          badge="源文件 + 模板"
          @update:files="updateUploadFiles"
        >
          <template #after-fields>
            <section class="mapper-panel">
              <div class="mapper-panel__header">
                <h3>模板选择</h3>
                <button class="mapper-btn" type="button" :disabled="templateLoading" @click="loadTemplates">
                  刷新模板
                </button>
              </div>
              <div class="mapper-controls mapper-controls--two">
                <label>
                  <span>模板中心</span>
                  <select v-model="selectedTemplateId" :disabled="templateLoading || templates.length === 0">
                    <option :value="0">不使用模板中心</option>
                    <option v-for="template in templates" :key="template.id" :value="template.id">
                      {{ template.displayName || template.originalFilename }}
                    </option>
                  </select>
                </label>
                <button
                  class="mapper-btn"
                  type="button"
                  :disabled="!templateFile || templateSaving"
                  @click="saveTemplateFile"
                >
                  {{ templateSaving ? '保存中...' : '上传到模板中心' }}
                </button>
              </div>
            </section>

            <section class="mapper-panel">
              <div class="mapper-panel__header">
                <h3>工作表设置</h3>
                <button class="mapper-btn" type="button" :disabled="!canInspect || inspecting" @click="inspectWorkbooks">
                  {{ inspecting ? '识别中...' : '识别字段' }}
                </button>
              </div>
              <div class="mapper-controls">
                <label>
                  <span>源文件 sheet</span>
                  <select v-model="sourceSheetName">
                    <option v-for="sheet in sourceInspection?.sheets || []" :key="sheet.name" :value="sheet.name">
                      {{ sheet.name }}
                    </option>
                  </select>
                </label>
                <label>
                  <span>源表头行</span>
                  <input v-model.number="sourceHeaderRow" min="1" type="number">
                </label>
                <label>
                  <span>源数据起始行</span>
                  <input v-model.number="sourceDataStartRow" min="1" type="number">
                </label>
                <label>
                  <span>模板 sheet</span>
                  <select v-model="templateSheetName">
                    <option v-for="sheet in templateInspection?.sheets || []" :key="sheet.name" :value="sheet.name">
                      {{ sheet.name }}
                    </option>
                  </select>
                </label>
                <label>
                  <span>模板表头行</span>
                  <input v-model.number="templateHeaderRow" min="1" type="number">
                </label>
                <label>
                  <span>模板写入行</span>
                  <input v-model.number="templateDataStartRow" min="1" type="number">
                </label>
              </div>
            </section>

            <section class="mapper-panel">
              <div class="mapper-panel__header">
                <h3>字段匹配</h3>
                <button class="mapper-btn" type="button" :disabled="!canBuildMappings" @click="autoMapFields">
                  自动匹配
                </button>
              </div>
              <div v-if="fieldMappings.length === 0" class="mapper-empty">
                请先上传源文件和模板，并点击识别字段。
              </div>
              <div v-else class="mapper-table-wrap">
                <table class="mapper-table">
                  <thead>
                    <tr>
                      <th>模板字段</th>
                      <th>源文件字段</th>
                      <th>样例值</th>
                      <th>必填</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr v-for="mapping in fieldMappings" :key="mapping.targetColumn">
                      <td>{{ mapping.targetHeader || `Column ${mapping.targetColumn}` }}</td>
                      <td>
                        <select
                          :value="mapping.sourceColumn"
                          @change="updateMappingSource(mapping.targetColumn, Number(($event.target as HTMLSelectElement).value))"
                        >
                          <option :value="0">不匹配</option>
                          <option
                            v-for="header in sourceHeaders"
                            :key="header.index"
                            :value="header.index"
                          >
                            {{ header.letter }} - {{ header.label || '(空表头)' }}
                          </option>
                        </select>
                      </td>
                      <td>{{ sourceSampleValue(mapping.sourceColumn) || '-' }}</td>
                      <td>
                        <input
                          type="checkbox"
                          :checked="mapping.required"
                          @change="toggleMappingRequired(mapping.targetColumn, ($event.target as HTMLInputElement).checked)"
                        >
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </section>

            <ResultSummary
              v-if="summaryItems.length > 0"
              :items="summaryItems"
              :status="success ? 'success' : 'error'"
              :warnings="historyWarnings"
            />
          </template>
        </ExcelUploadSection>
      </div>

      <div class="jane-side">
        <FilePrecheckPanel :groups="fileGroups" />
        <ProcessHistoryPanel :records="historyRecords" @clear="clearHistory" />
      </div>
    </div>
      </ExcelProcessPageShell>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'

import { readErrorMessage } from '../../shared/api/backendClient'
import {
  areRequiredFilesReady,
  serializeInputFiles,
} from '../../shared/files/fileGroups'
import {
  EXCEL_ACCEPT_ALL_FORMATS,
  EXCEL_ACCEPT_ALL_FORMATS_LABEL,
} from '../../shared/files/excelFormats'
import {
  appendModuleHistory,
  downloadCurrentProcessResult,
  clearModuleHistory,
  loadModuleHistory,
  readProcessHistoryMetadata,
  type BackendProcessHistoryMetadata,
  type ProcessHistoryRecord,
  type ProcessHistoryStatus,
  type ProcessSummaryItem,
} from '../../shared/process/processHistory'
import { useProcessHistoryResultPageLink } from '../../shared/process/useProcessHistoryResultPageLink'
import {
  buildExcelFileGroups,
  ExcelProcessPageShell,
  ExcelResultNotice,
  ExcelUploadSection,
  type ExcelFileField,
  type ExcelNoticeTone,
  type ExcelPageStat,
  type ExcelToolbarAction,
} from '../../shared/ui/excel-process'
import FilePrecheckPanel from '../../shared/ui/FilePrecheckPanel.vue'
import ProcessHistoryPanel from '../../shared/ui/ProcessHistoryPanel.vue'
import ResultSummary from '../../shared/ui/ResultSummary.vue'
import {
  fetchAutomationTemplates,
  uploadAutomationTemplate,
  type AutomationTemplate,
} from '../web-automation/webAutomationApi'
import ExcelSmartProcessPanel from './ExcelSmartProcessPanel.vue'
import {
  inspectExcelTemplateMapperWorkbook,
  processExcelTemplateMapperFiles,
  type ExcelTemplateMapperInspectionResponse,
} from './excelTemplateMapperApi'
import {
  buildAutoFieldMappings,
  buildExcelTemplateMapperSummary,
  excelTemplateMapperModuleId,
  excelTemplateMapperModuleName,
  excelTemplateMapperStorageKey,
  toBackendFieldMappings,
  type ExcelTemplateMapperFieldMapping,
  type ExcelTemplateMapperHeader,
} from './excelTemplateMapperModel'

type CurrentResultDownloadMetadata = ReturnType<typeof readProcessHistoryMetadata>

const activeMode = ref<'smart' | 'mapping'>('smart')

const sourceFiles = ref<File[]>([])
const templateFiles = ref<File[]>([])
const templates = ref<AutomationTemplate[]>([])
const selectedTemplateId = ref(0)
const sourceInspection = ref<ExcelTemplateMapperInspectionResponse | null>(null)
const templateInspection = ref<ExcelTemplateMapperInspectionResponse | null>(null)
const sourceSheetName = ref('')
const templateSheetName = ref('')
const sourceHeaderRow = ref(1)
const sourceDataStartRow = ref(2)
const templateHeaderRow = ref(1)
const templateDataStartRow = ref(2)
const fieldMappings = ref<ExcelTemplateMapperFieldMapping[]>([])
const inspecting = ref(false)
const processing = ref(false)
const templateLoading = ref(false)
const templateSaving = ref(false)
const progress = ref(0)
const message = ref('')
const messageTone = ref<ExcelNoticeTone>('info')
const success = ref(false)
const resultFile = ref('')
const summaryItems = ref<ProcessSummaryItem[]>([])
const historyWarnings = ref<string[]>([])
const downloadError = ref('')
const currentResultDownload = ref<CurrentResultDownloadMetadata>({})
const historyRecords = ref<ProcessHistoryRecord[]>(
  loadModuleHistory(excelTemplateMapperModuleId),
)

const {
  historyResultToolbarTitle,
  openHistoryResultPage,
} = useProcessHistoryResultPageLink({
  moduleId: excelTemplateMapperModuleId,
  processing,
})

const sourceFile = computed(() => sourceFiles.value[0] ?? null)
const templateFile = computed(() => templateFiles.value[0] ?? null)
const sourceHeaders = computed<ExcelTemplateMapperHeader[]>(() => sourceInspection.value?.selected_sheet.headers ?? [])
const templateHeaders = computed<ExcelTemplateMapperHeader[]>(() => templateInspection.value?.selected_sheet.headers ?? [])
const canInspect = computed(() => Boolean(sourceFile.value && (templateFile.value || selectedTemplateId.value > 0)))
const canBuildMappings = computed(() => sourceHeaders.value.length > 0 && templateHeaders.value.length > 0)
const canProcess = computed(() => areRequiredFilesReady(fileGroups.value) && fieldMappings.value.length > 0)
const selectedFileCount = computed(() => sourceFiles.value.length + templateFiles.value.length)

const uploadFields = computed<ExcelFileField[]>(() => [
  {
    id: 'source',
    label: '用户源 Excel',
    files: sourceFiles.value,
    accept: EXCEL_ACCEPT_ALL_FORMATS,
    acceptLabel: EXCEL_ACCEPT_ALL_FORMATS_LABEL,
    expectedCount: 1,
  },
  {
    id: 'template',
    label: '标准模板 Excel',
    files: templateFiles.value,
    accept: EXCEL_ACCEPT_ALL_FORMATS,
    acceptLabel: EXCEL_ACCEPT_ALL_FORMATS_LABEL,
    expectedCount: 1,
    required: selectedTemplateId.value === 0,
  },
])

const fileGroups = computed(() => buildExcelFileGroups(uploadFields.value))
const pageStats = computed<ExcelPageStat[]>(() => [
  {
    id: 'selected-files',
    label: '已选文件',
    value: selectedFileCount.value,
    icon: 'files',
    tone: 'blue',
  },
  {
    id: 'mapped-fields',
    label: '已匹配字段',
    value: fieldMappings.value.filter((mapping) => mapping.sourceColumn > 0).length,
    icon: 'link',
    tone: 'green',
  },
  {
    id: 'history-records',
    label: '处理记录',
    value: historyRecords.value.length,
    icon: 'clock',
    tone: 'slate',
  },
])

const toolbarStatus = computed(() => {
  if (processing.value) return '正在生成结果'
  if (inspecting.value) return '正在识别字段'
  if (fieldMappings.value.length > 0) {
    return `已匹配 ${fieldMappings.value.filter((mapping) => mapping.sourceColumn > 0).length}/${fieldMappings.value.length} 个字段`
  }
  return '请先上传源文件和模板'
})

const toolbarActions = computed<ExcelToolbarAction[]>(() => [
  {
    id: 'reset',
    label: '重置',
    icon: 'refresh-cw',
    disabled: processing.value || inspecting.value,
    onClick: resetForm,
  },
  {
    id: 'download',
    label: '下载结果',
    icon: 'download',
    visible: success.value && Boolean(resultFile.value),
    onClick: downloadResult,
  },
  {
    id: 'download-history-result',
    label: '下载历史结果',
    icon: 'download-cloud',
    disabled: processing.value || inspecting.value,
    title: historyResultToolbarTitle.value,
    onClick: openHistoryResultPage,
  },
  {
    id: 'process',
    label: processing.value ? '生成中...' : '生成结果',
    icon: processing.value ? 'loader' : 'play-circle',
    primary: true,
    disabled: !canProcess.value || processing.value || inspecting.value,
    onClick: startProcess,
  },
])

const noticeMessage = computed(() => downloadError.value || message.value)

watch([sourceHeaderRow, templateHeaderRow], () => {
  clearInspectionState()
})

watch(fieldMappings, saveMappingsToLocalStorage, { deep: true })

watch(activeMode, (mode) => {
  if (mode === 'mapping' && templates.value.length === 0) {
    void loadTemplates()
  }
})

onMounted(() => {
  loadMappingsFromLocalStorage()
})

function updateUploadFiles(fieldId: string, files: File[]): void {
  if (fieldId === 'source') {
    sourceFiles.value = files
    clearResultState()
    clearInspectionState()
    return
  }

  if (fieldId === 'template') {
    templateFiles.value = files
    clearResultState()
    templateInspection.value = null
    templateSheetName.value = ''
    fieldMappings.value = []
  }
}

async function loadTemplates(): Promise<void> {
  templateLoading.value = true
  try {
    templates.value = await fetchAutomationTemplates(excelTemplateMapperModuleId)
  } catch {
    templates.value = []
  } finally {
    templateLoading.value = false
  }
}

async function saveTemplateFile(): Promise<void> {
  if (!templateFile.value) return

  templateSaving.value = true
  try {
    const template = await uploadAutomationTemplate({
      moduleId: excelTemplateMapperModuleId,
      templateKey: 'default',
      displayName: templateFile.value.name,
      file: templateFile.value,
    })
    templates.value = [template, ...templates.value.filter((item) => item.id !== template.id)]
    selectedTemplateId.value = template.id
    messageTone.value = 'success'
    message.value = '模板已上传到模板中心。'
  } catch (error) {
    messageTone.value = 'error'
    message.value = readErrorMessage(error, '模板上传失败')
  } finally {
    templateSaving.value = false
  }
}

async function inspectWorkbooks(): Promise<void> {
  if (!sourceFile.value) {
    showWarning('请先上传用户源 Excel。')
    return
  }
  if (!templateFile.value && selectedTemplateId.value <= 0) {
    showWarning('请上传标准模板或选择模板中心记录。')
    return
  }

  inspecting.value = true
  clearResultState()
  try {
    sourceInspection.value = await inspectExcelTemplateMapperWorkbook({
      file: sourceFile.value,
      sheetName: sourceSheetName.value || undefined,
      headerRow: sourceHeaderRow.value,
    })
    sourceSheetName.value = sourceInspection.value.selected_sheet.name
    sourceDataStartRow.value = sourceInspection.value.selected_sheet.header_row + 1

    templateInspection.value = await inspectExcelTemplateMapperWorkbook({
      file: templateFile.value || undefined,
      templateId: selectedTemplateId.value || undefined,
      sheetName: templateSheetName.value || undefined,
      headerRow: templateHeaderRow.value,
    })
    templateSheetName.value = templateInspection.value.selected_sheet.name
    templateDataStartRow.value = templateInspection.value.selected_sheet.header_row + 1
    autoMapFields()
    messageTone.value = 'success'
    message.value = '字段识别完成，请确认字段匹配。'
  } catch (error) {
    messageTone.value = 'error'
    message.value = readErrorMessage(error, '字段识别失败，请检查 Excel 文件和表头行')
  } finally {
    inspecting.value = false
  }
}

function autoMapFields(): void {
  if (!canBuildMappings.value) return
  fieldMappings.value = buildAutoFieldMappings(sourceHeaders.value, templateHeaders.value)
}

function updateMappingSource(targetColumn: number, sourceColumn: number): void {
  const sourceHeader = sourceHeaders.value.find((header) => header.index === sourceColumn)
  fieldMappings.value = fieldMappings.value.map((mapping) =>
    mapping.targetColumn === targetColumn
      ? {
          ...mapping,
          sourceColumn,
          sourceHeader: sourceHeader?.label ?? '',
        }
      : mapping,
  )
}

function toggleMappingRequired(targetColumn: number, required: boolean): void {
  fieldMappings.value = fieldMappings.value.map((mapping) =>
    mapping.targetColumn === targetColumn ? { ...mapping, required } : mapping,
  )
}

async function startProcess(): Promise<void> {
  if (!sourceFile.value) {
    showWarning('请先上传用户源 Excel。')
    return
  }
  if (!templateFile.value && selectedTemplateId.value <= 0) {
    showWarning('请上传标准模板或选择模板中心记录。')
    return
  }
  if (fieldMappings.value.length === 0) {
    showWarning('请先识别字段并确认匹配。')
    return
  }

  const unmappedRequired = fieldMappings.value.filter((mapping) => mapping.required && mapping.sourceColumn <= 0)
  if (unmappedRequired.length > 0) {
    showWarning(`还有 ${unmappedRequired.length} 个必填模板字段未匹配。`)
    return
  }

  const startedAt = Date.now()
  const inputFiles = serializeInputFiles(fileGroups.value)
  processing.value = true
  progress.value = 0
  clearResultState()

  try {
    const response = await processExcelTemplateMapperFiles(
      {
        sourceFile: sourceFile.value,
        templateFile: templateFile.value,
        templateId: selectedTemplateId.value || undefined,
        config: {
          source_sheet_name: sourceSheetName.value,
          template_sheet_name: templateSheetName.value,
          source_header_row: sourceHeaderRow.value,
          source_data_start_row: sourceDataStartRow.value,
          template_header_row: templateHeaderRow.value,
          template_data_start_row: templateDataStartRow.value,
          mappings: toBackendFieldMappings(fieldMappings.value),
        },
      },
      (nextProgress) => {
        progress.value = nextProgress
      },
    )
    success.value = response.success
    resultFile.value = response.output_file ?? ''
    messageTone.value = response.success ? 'success' : 'error'
    message.value = response.message
    summaryItems.value = buildExcelTemplateMapperSummary(response)
    recordHistory(response.success ? 'success' : 'error', startedAt, inputFiles, response)
  } catch (error) {
    success.value = false
    messageTone.value = 'error'
    message.value = readErrorMessage(error, '处理失败，请检查字段匹配和模板设置')
    summaryItems.value = [
      {
        label: '处理状态',
        value: '失败',
        note: '请检查 sheet、表头行、写入行和必填字段匹配。',
      },
    ]
    recordHistory('error', startedAt, inputFiles)
  } finally {
    processing.value = false
  }
}

async function downloadResult(): Promise<void> {
  downloadError.value = ''

  try {
    await downloadCurrentProcessResult({
      outputFile: resultFile.value,
      resultDownloadPath: currentResultDownload.value.resultDownloadPath,
      resultDownloadBackendTarget: currentResultDownload.value.resultDownloadBackendTarget,
      resultFile: currentResultDownload.value.resultFile,
      legacyDownloadPath: (filename) => `/api/excel-template-mapper/download/${encodeURIComponent(filename)}`,
      fallbackFilename: 'excel_template_mapper_result.xlsx',
    })
  } catch (error) {
    downloadError.value = readErrorMessage(error, '下载结果失败，请稍后重试')
    messageTone.value = 'error'
  }
}

function resetForm(): void {
  sourceFiles.value = []
  templateFiles.value = []
  selectedTemplateId.value = 0
  sourceHeaderRow.value = 1
  sourceDataStartRow.value = 2
  templateHeaderRow.value = 1
  templateDataStartRow.value = 2
  sourceSheetName.value = ''
  templateSheetName.value = ''
  fieldMappings.value = []
  sourceInspection.value = null
  templateInspection.value = null
  processing.value = false
  inspecting.value = false
  clearResultState()
}

function clearInspectionState(): void {
  sourceInspection.value = null
  templateInspection.value = null
  sourceSheetName.value = ''
  templateSheetName.value = ''
  fieldMappings.value = []
}

function clearResultState(): void {
  progress.value = 0
  message.value = ''
  downloadError.value = ''
  success.value = false
  resultFile.value = ''
  currentResultDownload.value = {}
  summaryItems.value = []
  historyWarnings.value = []
}

function showWarning(nextMessage: string): void {
  messageTone.value = 'warning'
  message.value = nextMessage
  downloadError.value = ''
  success.value = false
  currentResultDownload.value = {}
  historyWarnings.value = []
}

function sourceSampleValue(sourceColumn: number): string {
  if (sourceColumn <= 0) return ''
  return sourceHeaders.value.find((header) => header.index === sourceColumn)?.sample_value ?? ''
}

function recordHistory(
  status: ProcessHistoryStatus,
  startedAt: number,
  inputFiles: string[],
  metadata: BackendProcessHistoryMetadata = {},
): void {
  const historyMetadata = readProcessHistoryMetadata(metadata)
  currentResultDownload.value = historyMetadata
  historyWarnings.value = historyMetadata.historyWarnings ?? []
  historyRecords.value = appendModuleHistory({
    ...historyMetadata,
    moduleId: excelTemplateMapperModuleId,
    moduleName: excelTemplateMapperModuleName,
    status,
    durationMs: Date.now() - startedAt,
    message: message.value,
    inputFiles,
    outputFile: resultFile.value,
    summary: summaryItems.value,
  })
}

function clearHistory(): void {
  clearModuleHistory(excelTemplateMapperModuleId)
  historyRecords.value = []
}

function saveMappingsToLocalStorage(): void {
  try {
    window.localStorage?.setItem(excelTemplateMapperStorageKey, JSON.stringify(fieldMappings.value))
  } catch {
    // Local mapping persistence is only a convenience and must not block processing.
  }
}

function loadMappingsFromLocalStorage(): void {
  try {
    const raw = window.localStorage?.getItem(excelTemplateMapperStorageKey)
    if (!raw) return
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return
    fieldMappings.value = parsed.filter((item): item is ExcelTemplateMapperFieldMapping =>
      Boolean(item && typeof item === 'object' && 'targetColumn' in item && 'sourceColumn' in item),
    )
  } catch {
    fieldMappings.value = []
  }
}
</script>

<style scoped>
.excel-processing-page {
  min-height: 100%;
  background: linear-gradient(180deg, #f5f8fb 0%, #eef7f6 100%);
}

.excel-mode-switch {
  display: inline-grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 3px;
  margin: 16px 24px 0;
  padding: 3px;
  background: #e2e8f0;
  border: 1px solid #cbd5e1;
  border-radius: 8px;
}

.excel-mode-switch button {
  min-width: 110px;
  min-height: 34px;
  padding: 0 14px;
  color: #475569;
  background: transparent;
  border: 0;
  border-radius: 6px;
  cursor: pointer;
  font-size: 13px;
  font-weight: 700;
}

.excel-mode-switch button.is-active {
  color: #0f766e;
  background: #ffffff;
  box-shadow: 0 1px 3px rgba(15, 23, 42, 0.12);
}

.mapper-panel {
  border: 1px solid rgba(148, 163, 184, 0.28);
  border-radius: 8px;
  margin-top: 16px;
  padding: 16px;
  background: #fff;
}

.mapper-panel__header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 12px;
}

.mapper-panel__header h3 {
  margin: 0;
  font-size: 16px;
  font-weight: 700;
  color: #1f2937;
}

.mapper-controls {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px;
}

.mapper-controls--two {
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: end;
}

.mapper-controls label {
  display: grid;
  gap: 6px;
  color: #475569;
  font-size: 13px;
}

.mapper-controls input,
.mapper-controls select,
.mapper-table select {
  width: 100%;
  min-height: 36px;
  border: 1px solid #cbd5e1;
  border-radius: 6px;
  padding: 0 10px;
  background: #fff;
  color: #111827;
  font-size: 14px;
}

.mapper-btn {
  min-height: 36px;
  border: 1px solid #cbd5e1;
  border-radius: 6px;
  padding: 0 12px;
  background: #fff;
  color: #1f2937;
  cursor: pointer;
  font-size: 14px;
}

.mapper-btn:disabled {
  color: #94a3b8;
  cursor: not-allowed;
}

.mapper-empty {
  border: 1px dashed #cbd5e1;
  border-radius: 8px;
  padding: 18px;
  color: #64748b;
  text-align: center;
}

.mapper-table-wrap {
  overflow-x: auto;
}

.mapper-table {
  width: 100%;
  border-collapse: collapse;
  min-width: 680px;
}

.mapper-table th,
.mapper-table td {
  border-bottom: 1px solid #e5e7eb;
  padding: 10px 8px;
  text-align: left;
  vertical-align: middle;
}

.mapper-table th {
  color: #475569;
  font-size: 12px;
  font-weight: 700;
  text-transform: uppercase;
}

@media (max-width: 920px) {
  .mapper-controls,
  .mapper-controls--two {
    grid-template-columns: 1fr;
  }
}

@media (max-width: 600px) {
  .excel-mode-switch {
    display: grid;
    margin: 12px 16px 0;
  }

  .excel-mode-switch button {
    min-width: 0;
  }
}
</style>
