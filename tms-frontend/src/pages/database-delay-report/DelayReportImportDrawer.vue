<template>
  <ElDrawer
    :model-value="modelValue"
    class="delay-import-drawer"
    size="92%"
    append-to-body
    :close-on-click-modal="false"
    destroy-on-close
    title="导入 Delay Report"
    @update:model-value="$emit('update:modelValue', $event)"
  >
    <div class="delay-import">
      <ElSteps :active="step" finish-status="success" align-center>
        <ElStep title="上传文件" />
        <ElStep title="选择数据区域" />
        <ElStep title="字段映射" />
        <ElStep title="数据预览" />
        <ElStep title="重复策略与导入" />
      </ElSteps>

      <ElAlert
        v-if="message"
        :title="message"
        :type="messageType"
        show-icon
        :closable="false"
      />

      <section v-if="step === 0" class="delay-import__stage">
        <h3>上传文件</h3>
        <p>上传包含 Delay 数据的 `.xlsx` 文件。上传后系统会识别 Sheet、表头和可自动匹配的字段。</p>
        <FileUploadBox
          class="delay-import__upload"
          :files="selectedFiles"
          label="Delay Report Excel"
          hint="点击或拖入包含 Delay 数据的 Excel 文件"
          :multiple="false"
          accept=".xlsx"
          accept-label="仅支持 .xlsx"
          @update:files="applySelectedFiles"
        />
        <ElButton type="primary" :loading="busy" :disabled="!selectedFile" @click="inspectInitialFile">
          上传并识别
        </ElButton>
      </section>

      <section v-else-if="step === 1 && inspection" class="delay-import__stage">
        <h3>选择数据区域</h3>
        <p>请选择需要导入的 Sheet 和表头所在行。修改后会重新读取来源列。</p>
        <div class="delay-import__area-controls">
          <label>
            <span>Sheet</span>
            <ElSelect v-model="selectedSheet" filterable>
              <ElOption v-for="sheet in inspection.sheets" :key="sheet.name" :label="sheet.name" :value="sheet.name" />
            </ElSelect>
          </label>
          <label>
            <span>表头行</span>
            <ElInputNumber v-model="headerRow" :min="1" :max="10000" controls-position="right" />
          </label>
        </div>
        <div class="delay-import__sample">
          <span v-for="header in inspection.selected_sheet.headers.slice(0, 12)" :key="header.index">
            {{ header.label }}
          </span>
        </div>
        <ElButton :disabled="busy" @click="step = 0">上一步</ElButton>
        <ElButton type="primary" :loading="busy" @click="confirmDataArea">确认数据区域</ElButton>
      </section>

      <section v-else-if="step === 2 && inspection" class="delay-import__stage">
        <div class="delay-import__stage-title">
          <div>
            <h3>字段映射</h3>
            <p>目标字段固定为 Delay Report，来源列来自上传文件。系统建议仍需人工确认。</p>
          </div>
          <div class="delay-import__profile-tools">
            <ElSelect v-model="selectedProfileId" placeholder="套用映射方案" clearable @change="applyProfile">
              <ElOption v-for="profile in profiles" :key="profile.id" :label="profile.profile_name" :value="profile.id" />
            </ElSelect>
            <ElInput v-model="profileName" placeholder="新方案名称" maxlength="128" />
            <ElButton :disabled="!profileName.trim()" @click="saveProfile">保存方案</ElButton>
          </div>
        </div>
        <div class="delay-import__mapping-table">
          <div class="delay-import__mapping-row delay-import__mapping-row--header">
            <span>Delay Report 目标字段</span>
            <span>Excel 来源列</span>
            <span>示例值</span>
            <span>状态</span>
          </div>
          <div v-for="field in DELAY_REPORT_FIELDS" :key="field.key" class="delay-import__mapping-row">
            <strong>{{ field.label }}<i v-if="field.required"> *</i></strong>
            <ElSelect
              :model-value="mapping[field.key]"
              filterable
              clearable
              placeholder="不导入此字段"
              @update:model-value="setMapping(field.key, $event)"
            >
              <ElOption
                v-for="header in inspection.selected_sheet.headers"
                :key="header.index"
                :label="`${header.label}（${columnLetter(header.index)}列）`"
                :value="header.index"
              />
            </ElSelect>
            <span class="delay-import__sample-value">{{ sourceSample(field.key) || '—' }}</span>
            <ElTag v-if="mapping[field.key]" :type="autoMatchedFields.has(field.key) ? 'success' : 'info'" size="small">
              {{ autoMatchedFields.has(field.key) ? '自动匹配' : '手工匹配' }}
            </ElTag>
            <ElTag v-else :type="field.required ? 'danger' : 'info'" size="small">未匹配</ElTag>
          </div>
        </div>
        <div class="delay-import__actions">
          <ElButton @click="step = 1">上一步</ElButton>
          <ElButton type="primary" :loading="busy" @click="generatePreview">生成预览</ElButton>
        </div>
      </section>

      <section v-else-if="step === 3 && preview" class="delay-import__stage">
        <h3>数据预览</h3>
        <div class="delay-import__stats">
          <strong>总计 {{ preview.summary.total_rows }} 行</strong>
          <span class="is-valid">有效 {{ preview.summary.valid_rows }} 行</span>
          <span class="is-error">错误 {{ preview.summary.error_rows }} 行</span>
          <span>警告 {{ preview.summary.warning_rows }} 行</span>
        </div>
        <ElTable v-if="preview.rows.length" :data="preview.rows" border max-height="360">
          <ElTableColumn prop="row_number" label="Excel 行" width="90" fixed />
          <ElTableColumn
            v-for="field in mappedFields"
            :key="field.key"
            :label="field.label"
            min-width="150"
          >
            <template #default="scope">{{ scope.row.values[field.key] ?? '' }}</template>
          </ElTableColumn>
        </ElTable>
        <div v-if="preview.errors.length" class="delay-import__issues">
          <strong>需要修正的问题</strong>
          <ul>
            <li v-for="(issue, index) in preview.errors.slice(0, 100)" :key="`${issue.row}-${issue.code}-${index}`">
              {{ issue.row ? `第 ${issue.row} 行：` : '' }}{{ issue.message }}
            </li>
          </ul>
        </div>
        <div class="delay-import__actions">
          <ElButton @click="step = 2">返回调整映射</ElButton>
          <ElButton type="primary" :disabled="!preview.commit_ready" @click="step = 4">设置重复策略</ElButton>
        </div>
      </section>

      <section v-else-if="step === 4" class="delay-import__stage">
        <h3>重复策略与导入</h3>
        <ElRadioGroup v-model="duplicateMode" class="delay-import__strategy">
          <ElRadioButton value="append">追加新记录</ElRadioButton>
          <ElRadioButton value="update">更新已有记录</ElRadioButton>
          <ElRadioButton value="skip">跳过重复记录</ElRadioButton>
        </ElRadioGroup>
        <div v-if="duplicateMode !== 'append'" class="delay-import__match-fields">
          <strong>选择用于判断重复的字段</strong>
          <ElCheckboxGroup v-model="matchFields">
            <ElCheckbox v-for="field in mappedFields" :key="field.key" :value="field.key">
              {{ field.label }}
            </ElCheckbox>
          </ElCheckboxGroup>
          <p>建议选择 PO Number、Salesline 和 Working Number；所选字段在每一行都必须有值。</p>
        </div>
        <div class="delay-import__actions">
          <ElButton @click="step = 3">返回预览</ElButton>
          <ElButton type="primary" :loading="busy" @click="commitImport">确认导入</ElButton>
        </div>
      </section>
    </div>
  </ElDrawer>
</template>

<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'

import FileUploadBox from '../../shared/ui/FileUploadBox.vue'
import {
  commitDelayReportImport,
  inspectDelayReportWorkbook,
  listDelayReportMappingProfiles,
  previewDelayReportImport,
  saveDelayReportMappingProfile,
} from './delayReportApi'
import type {
  DelayReportImportPreview,
  DelayReportImportResult,
  DelayReportMappingProfile,
  WorkbookInspection,
} from './delayReportApi'
import {
  DELAY_REPORT_FIELDS,
  validateImportSettings,
} from './delayReportModel'
import type {
  DelayReportDuplicateMode,
  DelayReportFieldKey,
} from './delayReportModel'

const props = defineProps<{ modelValue: boolean }>()
const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  imported: [result: DelayReportImportResult]
}>()

const step = ref(0)
const busy = ref(false)
const selectedFiles = ref<File[]>([])
const inspection = ref<WorkbookInspection | null>(null)
const selectedSheet = ref('')
const headerRow = ref(1)
const mapping = reactive<Partial<Record<DelayReportFieldKey, number>>>({})
const autoMatchedFields = ref(new Set<DelayReportFieldKey>())
const preview = ref<DelayReportImportPreview | null>(null)
const duplicateMode = ref<DelayReportDuplicateMode>('append')
const matchFields = ref<DelayReportFieldKey[]>([])
const profiles = ref<DelayReportMappingProfile[]>([])
const selectedProfileId = ref<number | undefined>()
const profileName = ref('')
const message = ref('')
const messageType = ref<'success' | 'warning' | 'error' | 'info'>('info')

const selectedFile = computed(() => selectedFiles.value[0] ?? null)
const mappedFields = computed(() => DELAY_REPORT_FIELDS.filter((field) => Boolean(mapping[field.key])))

watch(() => props.modelValue, (visible) => {
  if (visible) void loadProfiles()
})

function applySelectedFiles(files: File[]): void {
  selectedFiles.value = files
  inspection.value = null
  preview.value = null
  message.value = ''
}

async function inspectInitialFile(): Promise<void> {
  if (!selectedFile.value) return
  busy.value = true
  try {
    applyInspection(await inspectDelayReportWorkbook(selectedFile.value))
    step.value = 1
  } catch (error) {
    showError(error, 'Excel 识别失败')
  } finally {
    busy.value = false
  }
}

async function confirmDataArea(): Promise<void> {
  if (!selectedFile.value) return
  busy.value = true
  try {
    const result = await inspectDelayReportWorkbook(selectedFile.value, undefined, {
      sheetName: selectedSheet.value,
      headerRow: headerRow.value,
    })
    applyInspection(result)
    applySuggestions(result)
    step.value = 2
  } catch (error) {
    showError(error, '数据区域读取失败')
  } finally {
    busy.value = false
  }
}

function applyInspection(result: WorkbookInspection): void {
  inspection.value = result
  selectedSheet.value = result.selected_sheet.name
  headerRow.value = result.selected_sheet.header_row
  preview.value = null
}

function applySuggestions(result: WorkbookInspection): void {
  for (const key of Object.keys(mapping) as DelayReportFieldKey[]) delete mapping[key]
  const autoMatched = new Set<DelayReportFieldKey>()
  for (const suggestion of result.suggestions) {
    mapping[suggestion.target_field] = suggestion.source_column
    autoMatched.add(suggestion.target_field)
  }
  autoMatchedFields.value = autoMatched
}

function setMapping(field: DelayReportFieldKey, value: unknown): void {
  const column = Number(value)
  if (Number.isInteger(column) && column > 0) mapping[field] = column
  else delete mapping[field]
  autoMatchedFields.value.delete(field)
  preview.value = null
}

function sourceSample(field: DelayReportFieldKey): string {
  const column = mapping[field]
  return inspection.value?.selected_sheet.headers.find((header) => header.index === column)?.sample_value ?? ''
}

function columnLetter(index: number): string {
  let value = index
  let result = ''
  while (value > 0) {
    value -= 1
    result = String.fromCharCode(65 + (value % 26)) + result
    value = Math.floor(value / 26)
  }
  return result
}

async function generatePreview(): Promise<void> {
  const settings = { mapping, duplicateMode: 'append' as const, matchFields: [] }
  const errors = validateImportSettings(settings)
  if (errors.length) {
    messageType.value = 'warning'
    message.value = errors.join('；')
    return
  }
  busy.value = true
  try {
    preview.value = await requestPreview('append', [])
    message.value = preview.value.commit_ready ? '' : '预览存在阻断错误，请修正后重试。'
    messageType.value = preview.value.commit_ready ? 'success' : 'warning'
    step.value = 3
  } catch (error) {
    showError(error, '生成预览失败')
  } finally {
    busy.value = false
  }
}

async function requestPreview(
  mode: DelayReportDuplicateMode,
  fields: DelayReportFieldKey[],
): Promise<DelayReportImportPreview> {
  if (!inspection.value) throw new Error('请重新识别 Excel')
  return previewDelayReportImport({
    upload_token: inspection.value.upload_token,
    sheet_name: selectedSheet.value,
    header_row: headerRow.value,
    mapping: { ...mapping },
    duplicate_mode: mode,
    match_fields: fields,
  })
}

async function commitImport(): Promise<void> {
  if (!inspection.value) return
  const errors = validateImportSettings({
    mapping,
    duplicateMode: duplicateMode.value,
    matchFields: matchFields.value,
  })
  if (errors.length) {
    messageType.value = 'warning'
    message.value = errors.join('；')
    return
  }
  busy.value = true
  try {
    preview.value = await requestPreview(duplicateMode.value, matchFields.value)
    if (!preview.value.commit_ready) {
      step.value = 3
      messageType.value = 'warning'
      message.value = '重复策略校验发现错误，请按预览提示修正。'
      return
    }
    const result = await commitDelayReportImport(inspection.value.upload_token)
    ElMessage.success(`导入完成：新增 ${result.created}，更新 ${result.updated}，跳过 ${result.skipped}`)
    emit('imported', result)
    emit('update:modelValue', false)
    reset()
  } catch (error) {
    showError(error, '导入失败')
  } finally {
    busy.value = false
  }
}

async function loadProfiles(): Promise<void> {
  try {
    profiles.value = await listDelayReportMappingProfiles()
  } catch {
    profiles.value = []
  }
}

function applyProfile(profileId: unknown): void {
  const profile = profiles.value.find((candidate) => candidate.id === Number(profileId))
  if (!profile) return
  for (const key of Object.keys(mapping) as DelayReportFieldKey[]) delete mapping[key]
  Object.assign(mapping, profile.mapping)
  autoMatchedFields.value = new Set()
  profileName.value = profile.profile_name
}

async function saveProfile(): Promise<void> {
  if (!inspection.value || !profileName.value.trim()) return
  try {
    await saveDelayReportMappingProfile({
      profile_name: profileName.value.trim(),
      sheet_name: selectedSheet.value,
      header_row: headerRow.value,
      header_fingerprint: inspection.value.fingerprint,
      mapping: { ...mapping },
    })
    await loadProfiles()
    ElMessage.success('映射方案已保存')
  } catch (error) {
    showError(error, '映射方案保存失败')
  }
}

function reset(): void {
  step.value = 0
  selectedFiles.value = []
  inspection.value = null
  preview.value = null
  duplicateMode.value = 'append'
  matchFields.value = []
  message.value = ''
  for (const key of Object.keys(mapping) as DelayReportFieldKey[]) delete mapping[key]
}

function showError(error: unknown, fallback: string): void {
  messageType.value = 'error'
  message.value = error instanceof Error && error.message ? error.message : fallback
}
</script>

<style scoped src="./delay-report.scss"></style>
