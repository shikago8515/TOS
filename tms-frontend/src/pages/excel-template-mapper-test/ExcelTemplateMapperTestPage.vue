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
        <fieldset class="mapper-processing-lock" :disabled="processing">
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
              <div class="mapper-source-switch" role="radiogroup" aria-label="模板来源">
                <label>
                  <input v-model="templateSourceMode" type="radio" value="upload" :disabled="processing">
                  上传模板
                </label>
                <label>
                  <input v-model="templateSourceMode" type="radio" value="template-center" :disabled="processing">
                  模板中心
                </label>
              </div>
              <div class="mapper-controls mapper-controls--two">
                <label>
                  <span>模板中心</span>
                  <select
                    v-model.number="selectedTemplateId"
                    :disabled="processing || templateSourceMode !== 'template-center' || templateLoading || templates.length === 0"
                  >
                    <option :value="0">请选择模板中心记录</option>
                    <option
                      v-for="template in templates"
                      :key="template.id"
                      :value="template.id"
                      :disabled="!isSupportedExcelTemplateFilename(template.originalFilename)"
                    >
                      {{ templateOptionLabel(template) }}
                    </option>
                  </select>
                </label>
                <button
                  class="mapper-btn"
                  type="button"
                  :disabled="templateSourceMode !== 'upload' || !templateFile || templateSaving"
                  @click="saveTemplateFile"
                >
                  {{ templateSaving ? '保存中...' : '上传到模板中心' }}
                </button>
              </div>
            </section>

            <section class="mapper-panel">
              <div class="mapper-panel__header">
                <h3>工作表设置</h3>
                <button class="mapper-btn" type="button" :disabled="processing || !canInspect || inspecting" @click="inspectWorkbooks">
                  {{ inspecting ? '识别中...' : '识别字段' }}
                </button>
              </div>
              <div class="mapper-controls">
                <label>
                  <span>源文件 sheet</span>
                  <select v-model="sourceSheetName" :disabled="processing">
                    <option v-for="sheet in sourceInspection?.sheets || []" :key="sheet.name" :value="sheet.name">
                      {{ sheet.name }}
                    </option>
                  </select>
                </label>
                <label>
                  <span>源表头行</span>
                  <input v-model.number="sourceHeaderRow" min="1" type="number" :disabled="processing">
                </label>
                <label>
                  <span>源数据起始行</span>
                  <input v-model.number="sourceDataStartRow" min="1" type="number" :disabled="processing">
                </label>
                <label>
                  <span>模板 sheet</span>
                  <select v-model="templateSheetName" :disabled="processing">
                    <option v-for="sheet in templateInspection?.sheets || []" :key="sheet.name" :value="sheet.name">
                      {{ sheet.name }}
                    </option>
                  </select>
                </label>
                <label>
                  <span>模板表头行</span>
                  <input v-model.number="templateHeaderRow" min="1" type="number" :disabled="processing">
                </label>
                <label>
                  <span>模板写入行</span>
                  <input v-model.number="templateDataStartRow" min="1" type="number" :disabled="processing">
                </label>
              </div>
            </section>

            <section class="mapper-panel">
              <div class="mapper-panel__header">
                <h3>字段匹配</h3>
                <button class="mapper-btn" type="button" :disabled="processing || !canBuildMappings" @click="autoMapFields">
                  自动匹配
                </button>
              </div>
              <div v-if="mappingIssues.length > 0" class="mapper-issues" role="alert">
                <p>检测到重复字段，已停止对应字段的自动匹配，请手工选择源文件字段。</p>
                <ul>
                  <li v-for="issue in mappingIssues" :key="issue">{{ issue }}</li>
                </ul>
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
                          :disabled="processing"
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
                          :disabled="processing"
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
        </fieldset>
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
  readProcessOutputFilename,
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
  buildAutoFieldMappingResult,
  buildExcelTemplateMappingContextKey,
  buildExcelTemplateMapperSummary,
  EXCEL_TEMPLATE_ACCEPT,
  EXCEL_TEMPLATE_ACCEPT_LABEL,
  excelTemplateMapperModuleId,
  excelTemplateMapperModuleName,
  isInspectionResponseCurrent,
  isSupportedExcelTemplateFilename,
  toExcelTemplateFileIdentity,
  toBackendFieldMappings,
  type ExcelTemplateMapperFieldMapping,
  type ExcelTemplateMapperHeader,
  type ExcelTemplateSourceMode,
} from './excelTemplateMapperModel'

type CurrentResultDownloadMetadata = ReturnType<typeof readProcessHistoryMetadata>

const activeMode = ref<'smart' | 'mapping'>('smart')

const sourceFiles = ref<File[]>([])
const templateFiles = ref<File[]>([])
const templates = ref<AutomationTemplate[]>([])
const templateSourceMode = ref<ExcelTemplateSourceMode>('upload')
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
const inspectedMappingContextKey = ref('')
const inspectionGeneration = ref(0)
const processingGeneration = ref(0)
const mappingIssues = ref<string[]>([])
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
let isApplyingInspectionResult = false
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
const selectedTemplate = computed(() => templates.value.find((template) => template.id === selectedTemplateId.value) ?? null)
const sourceHeaders = computed<ExcelTemplateMapperHeader[]>(() => sourceInspection.value?.selected_sheet.headers ?? [])
const templateHeaders = computed<ExcelTemplateMapperHeader[]>(() => templateInspection.value?.selected_sheet.headers ?? [])
const isTemplateSourceReady = computed(() => {
  if (templateSourceMode.value === 'upload') {
    return Boolean(templateFile.value && isSupportedExcelTemplateFilename(templateFile.value.name))
  }
  return Boolean(
    selectedTemplateId.value > 0
    && selectedTemplate.value
    && isSupportedExcelTemplateFilename(selectedTemplate.value.originalFilename),
  )
})
const canInspect = computed(() => Boolean(sourceFile.value && isTemplateSourceReady.value))
const currentMappingContextKey = computed(() => buildExcelTemplateMappingContextKey({
  sourceFile: toExcelTemplateFileIdentity(sourceFile.value),
  templateSourceMode: templateSourceMode.value,
  templateFile: templateSourceMode.value === 'upload'
    ? toExcelTemplateFileIdentity(templateFile.value)
    : null,
  templateId: templateSourceMode.value === 'template-center' ? selectedTemplateId.value : 0,
  sourceSheetName: sourceSheetName.value,
  sourceHeaderRow: sourceHeaderRow.value,
  templateSheetName: templateSheetName.value,
  templateHeaderRow: templateHeaderRow.value,
}))
const currentInspectionRequestContextKey = computed(() => buildExcelTemplateMappingContextKey({
  sourceFile: toExcelTemplateFileIdentity(sourceFile.value),
  templateSourceMode: templateSourceMode.value,
  templateFile: templateSourceMode.value === 'upload'
    ? toExcelTemplateFileIdentity(templateFile.value)
    : null,
  templateId: templateSourceMode.value === 'template-center' ? selectedTemplateId.value : 0,
  sourceSheetName: sourceSheetName.value || '__auto_source_sheet__',
  sourceHeaderRow: sourceHeaderRow.value,
  templateSheetName: templateSheetName.value || '__auto_template_sheet__',
  templateHeaderRow: templateHeaderRow.value,
}))
const canBuildMappings = computed(() => (
  sourceHeaders.value.length > 0
  && templateHeaders.value.length > 0
  && inspectedMappingContextKey.value.length > 0
  && inspectedMappingContextKey.value === currentMappingContextKey.value
))
const canProcess = computed(() => (
  areRequiredFilesReady(fileGroups.value)
  && isTemplateSourceReady.value
  && fieldMappings.value.length > 0
  && inspectedMappingContextKey.value.length > 0
  && inspectedMappingContextKey.value === currentMappingContextKey.value
  && fieldMappings.value.every((mapping) => !mapping.required || mapping.sourceColumn > 0)
))
const selectedFileCount = computed(() => (
  sourceFiles.value.length
  + (templateSourceMode.value === 'upload' ? templateFiles.value.length : 0)
))

const uploadFields = computed<ExcelFileField[]>(() => {
  const fields: ExcelFileField[] = [{
    id: 'source',
    label: '用户源 Excel',
    files: sourceFiles.value,
    accept: EXCEL_ACCEPT_ALL_FORMATS,
    acceptLabel: EXCEL_ACCEPT_ALL_FORMATS_LABEL,
    expectedCount: 1,
  }]
  if (templateSourceMode.value === 'upload') {
    fields.push({
      id: 'template',
      label: '标准模板 Excel',
      files: templateFiles.value,
      accept: EXCEL_TEMPLATE_ACCEPT,
      acceptLabel: EXCEL_TEMPLATE_ACCEPT_LABEL,
      expectedCount: 1,
    })
  }
  return fields
})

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

watch(currentInspectionRequestContextKey, () => {
  if (isApplyingInspectionResult) return
  if (
    inspecting.value
    || (
      inspectedMappingContextKey.value
      && currentMappingContextKey.value !== inspectedMappingContextKey.value
    )
  ) {
    invalidateMappingContext('文件或工作表设置已变化，请重新识别字段')
  }
}, { flush: 'sync' })

watch(templateSourceMode, (mode) => {
  if (mode === 'upload') {
    selectedTemplateId.value = 0
  } else {
    templateFiles.value = []
    templateInspection.value = null
    templateSheetName.value = ''
  }
  invalidateMappingContext('模板来源已变化，请重新识别字段')
})

watch(activeMode, (mode) => {
  if (mode === 'mapping' && templates.value.length === 0) {
    void loadTemplates()
  }
})

onMounted(() => {
  try {
    localStorage.removeItem('tos.excelTemplateMapperTest.mapping.v1')
  } catch {
    // 浏览器禁用本地存储时，不阻断当前页面。
  }
})

function updateUploadFiles(fieldId: string, files: File[]): void {
  if (processing.value) return

  if (fieldId === 'source') {
    sourceFiles.value = files
    sourceInspection.value = null
    sourceSheetName.value = ''
    invalidateMappingContext('文件已变化，请重新识别字段')
    return
  }

  if (fieldId === 'template') {
    templateFiles.value = files
    templateInspection.value = null
    templateSheetName.value = ''
    invalidateMappingContext('文件已变化，请重新识别字段')
  }
}

function templateOptionLabel(template: AutomationTemplate): string {
  const label = template.displayName || template.originalFilename
  return isSupportedExcelTemplateFilename(template.originalFilename)
    ? label
    : `${label}（不支持，请另存）`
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
  if (!isSupportedExcelTemplateFilename(templateFile.value.name)) {
    showWarning('模板仅支持 .xlsx 或 .xlsm；请将 .xls 另存后重试。')
    return
  }

  templateSaving.value = true
  try {
    const template = await uploadAutomationTemplate({
      moduleId: excelTemplateMapperModuleId,
      templateKey: 'default',
      displayName: templateFile.value.name,
      file: templateFile.value,
    })
    templates.value = [template, ...templates.value.filter((item) => item.id !== template.id)]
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
  const nextSourceFile = sourceFile.value
  if (!nextSourceFile) {
    showWarning('请先上传用户源 Excel。')
    return
  }
  if (!isTemplateSourceReady.value) {
    showWarning(templateSourceMode.value === 'upload'
      ? '请上传 .xlsx 或 .xlsm 标准模板。'
      : '请选择受支持的模板中心记录。')
    return
  }

  const requestedContextKey = currentInspectionRequestContextKey.value
  if (!requestedContextKey) {
    showWarning('请检查模板来源和表头行设置。')
    return
  }

  invalidateMappingContext()
  const requestGeneration = ++inspectionGeneration.value
  inspecting.value = true
  try {
    const [sourceResult, templateResult] = await Promise.all([
      inspectExcelTemplateMapperWorkbook({
        file: nextSourceFile,
        sheetName: sourceSheetName.value || undefined,
        headerRow: sourceHeaderRow.value,
        workbookRole: 'source',
      }),
      inspectExcelTemplateMapperWorkbook({
        file: templateSourceMode.value === 'upload' ? templateFile.value ?? undefined : undefined,
        templateId: templateSourceMode.value === 'template-center' ? selectedTemplateId.value : undefined,
        sheetName: templateSheetName.value || undefined,
        headerRow: templateHeaderRow.value,
        workbookRole: 'template',
      }),
    ])
    // 首次检查时 Sheet 尚未解析，用自动 Sheet 占位 key 保护请求；响应后再绑定真实 Sheet key。
    if (!isInspectionResponseCurrent(
      requestGeneration,
      inspectionGeneration.value,
      requestedContextKey,
      currentInspectionRequestContextKey.value,
    )) return

    isApplyingInspectionResult = true
    try {
      sourceInspection.value = sourceResult
      templateInspection.value = templateResult
      sourceSheetName.value = sourceResult.selected_sheet.name
      templateSheetName.value = templateResult.selected_sheet.name
      sourceDataStartRow.value = sourceResult.selected_sheet.header_row + 1
      templateDataStartRow.value = templateResult.selected_sheet.header_row + 1
      const mappingResult = buildAutoFieldMappingResult(
        sourceResult.selected_sheet.headers,
        templateResult.selected_sheet.headers,
      )
      fieldMappings.value = mappingResult.mappings
      mappingIssues.value = mappingResult.issues
      inspectedMappingContextKey.value = currentMappingContextKey.value
    } finally {
      isApplyingInspectionResult = false
    }
    messageTone.value = 'success'
    message.value = '字段识别完成，请确认字段匹配。'
  } catch (error) {
    if (!isInspectionResponseCurrent(
      requestGeneration,
      inspectionGeneration.value,
      requestedContextKey,
      currentInspectionRequestContextKey.value,
    )) return
    messageTone.value = 'error'
    message.value = readErrorMessage(error, '字段识别失败，请检查 Excel 文件和表头行')
  } finally {
    if (requestGeneration === inspectionGeneration.value) {
      inspecting.value = false
    }
  }
}

function autoMapFields(): void {
  if (!canBuildMappings.value) return
  const mappingResult = buildAutoFieldMappingResult(sourceHeaders.value, templateHeaders.value)
  fieldMappings.value = mappingResult.mappings
  mappingIssues.value = mappingResult.issues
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
  if (!isTemplateSourceReady.value) {
    showWarning(templateSourceMode.value === 'upload'
      ? '请上传 .xlsx 或 .xlsm 标准模板。'
      : '请选择受支持的模板中心记录。')
    return
  }
  if (fieldMappings.value.length === 0) {
    showWarning('请先识别字段并确认匹配。')
    return
  }
  if (
    !inspectedMappingContextKey.value
    || inspectedMappingContextKey.value !== currentMappingContextKey.value
  ) {
    showWarning('文件或工作表设置已变化，请重新识别字段。')
    return
  }

  const unmappedRequired = fieldMappings.value.filter((mapping) => mapping.required && mapping.sourceColumn <= 0)
  if (unmappedRequired.length > 0) {
    showWarning(`还有 ${unmappedRequired.length} 个必填模板字段未匹配。`)
    return
  }

  const startedAt = Date.now()
  const inputFiles = serializeInputFiles(fileGroups.value)
  const requestGeneration = ++processingGeneration.value
  const requestedContextKey = currentMappingContextKey.value
  processing.value = true
  progress.value = 0
  clearResultState()

  try {
    const response = await processExcelTemplateMapperFiles(
      {
        sourceFile: sourceFile.value,
        templateFile: templateSourceMode.value === 'upload' ? templateFile.value : undefined,
        templateId: templateSourceMode.value === 'template-center' ? selectedTemplateId.value : undefined,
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
        if (isProcessResponseCurrent(requestGeneration, requestedContextKey)) {
          progress.value = nextProgress
        }
      },
    )
    if (!isProcessResponseCurrent(requestGeneration, requestedContextKey)) return
    success.value = response.success
    resultFile.value = readProcessOutputFilename(response)
    messageTone.value = response.success ? 'success' : 'error'
    message.value = response.message
    summaryItems.value = buildExcelTemplateMapperSummary(response)
    const templateWarnings = response.template_warnings ?? []
    const historyMetadata = readProcessHistoryMetadata(response)
    historyWarnings.value = Array.from(new Set([
      ...(historyMetadata.historyWarnings ?? []),
      ...templateWarnings,
    ]))
    recordHistory(response.success ? 'success' : 'error', startedAt, inputFiles, {
      ...historyMetadata,
      historyWarnings: historyWarnings.value,
    })
  } catch (error) {
    if (!isProcessResponseCurrent(requestGeneration, requestedContextKey)) return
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
    if (isProcessResponseCurrent(requestGeneration, requestedContextKey)) {
      processing.value = false
    }
  }
}

function isProcessResponseCurrent(requestGeneration: number, requestedContextKey: string): boolean {
  return isInspectionResponseCurrent(
    requestGeneration,
    processingGeneration.value,
    requestedContextKey,
    currentMappingContextKey.value,
  )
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
  invalidateMappingContext()
  sourceFiles.value = []
  templateFiles.value = []
  selectedTemplateId.value = 0
  sourceHeaderRow.value = 1
  sourceDataStartRow.value = 2
  templateHeaderRow.value = 1
  templateDataStartRow.value = 2
  sourceSheetName.value = ''
  templateSheetName.value = ''
  sourceInspection.value = null
  templateInspection.value = null
  processing.value = false
  inspecting.value = false
  clearResultState()
}

function invalidateMappingContext(notice = ''): void {
  inspectionGeneration.value += 1
  processingGeneration.value += 1
  inspecting.value = false
  processing.value = false
  inspectedMappingContextKey.value = ''
  fieldMappings.value = []
  mappingIssues.value = []
  clearResultState()
  if (notice) {
    messageTone.value = 'warning'
    message.value = notice
  }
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
  historyMetadata: CurrentResultDownloadMetadata = {},
): void {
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

.mapper-processing-lock {
  min-width: 0;
  margin: 0;
  padding: 0;
  border: 0;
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

.mapper-source-switch {
  display: flex;
  flex-wrap: wrap;
  gap: 16px;
  margin-bottom: 12px;
  color: #334155;
  font-size: 14px;
}

.mapper-source-switch label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  cursor: pointer;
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

.mapper-issues {
  margin-bottom: 12px;
  border: 1px solid #f59e0b;
  border-radius: 8px;
  padding: 10px 12px;
  background: #fffbeb;
  color: #92400e;
  font-size: 13px;
}

.mapper-issues p {
  margin: 0 0 6px;
  font-weight: 700;
}

.mapper-issues ul {
  margin: 0;
  padding-left: 20px;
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
