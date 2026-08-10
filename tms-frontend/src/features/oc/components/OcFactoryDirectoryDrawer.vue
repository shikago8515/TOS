<template>
  <ElDrawer
    :model-value="modelValue"
    title="管理工厂目录"
    size="680px"
    append-to-body
    class="factory-directory-drawer"
    @update:model-value="$emit('update:modelValue', $event)"
  >
    <div class="factory-directory-intro">
      <div>
        <strong>数据驱动的 Factory Code 映射</strong>
        <p>保存后会自动供 All Styles、Factory OC 与 OC Available 使用，无需修改代码。</p>
      </div>
      <span>{{ factories.length }} 个工厂</span>
    </div>

    <section class="factory-directory-section">
      <header>
        <div>
          <h3>当前目录</h3>
          <p>Factory Code 是唯一标识；Factory 是对应的工厂名称。</p>
        </div>
      </header>
      <div class="factory-directory-list">
        <div v-for="factory in factories" :key="factory.factory_code" class="factory-directory-item">
          <strong>{{ factory.factory_code }}</strong>
          <span>{{ factory.factory_name }}</span>
          <ElButton
            class="factory-directory-delete"
            text
            circle
            :icon="Delete"
            :loading="deletingCode === factory.factory_code"
            :disabled="saving || Boolean(deletingCode)"
            :aria-label="`删除工厂 ${factory.factory_code}`"
            title="删除工厂"
            @click="$emit('delete', factory)"
          />
        </div>
        <div v-if="!factories.length" class="factory-directory-empty">还没有工厂映射</div>
      </div>
    </section>

    <section class="factory-directory-section factory-directory-editor" @paste="handlePaste">
      <header>
        <div>
          <h3>新增或更新映射</h3>
          <p>可动态增加多行，也可直接从 Excel 复制两列后粘贴。</p>
        </div>
        <div class="factory-directory-actions">
          <ElButton :icon="DocumentCopy" :disabled="saving" @click="pasteFromClipboard">粘贴两列</ElButton>
          <ElButton :icon="Plus" :disabled="saving" @click="addRow">添加一行</ElButton>
        </div>
      </header>

      <div class="factory-draft-heading" aria-hidden="true">
        <span>#</span><span>Factory Code</span><span>Factory</span><span />
      </div>
      <div class="factory-draft-list">
        <div v-for="(draft, index) in drafts" :key="draft.key" class="factory-draft-row">
          <span class="factory-draft-index">{{ index + 1 }}</span>
          <ElSelect
            v-model="draft.factory_code"
            filterable
            allow-create
            default-first-option
            :disabled="saving"
            placeholder="输入或选择 Code"
            @change="applyExistingFactory(draft)"
          >
            <ElOption
              v-for="factory in factories"
              :key="factory.factory_code"
              :label="factory.factory_code"
              :value="factory.factory_code"
            >
              <span class="factory-option-code">{{ factory.factory_code }}</span>
              <span class="factory-option-name">{{ factory.factory_name }}</span>
            </ElOption>
          </ElSelect>
          <ElInput
            v-model="draft.factory_name"
            :disabled="saving"
            maxlength="255"
            placeholder="输入 Factory 名称"
          />
          <ElButton
            text
            circle
            :icon="Delete"
            :disabled="saving || drafts.length === 1"
            aria-label="删除此工厂行"
            @click="removeRow(index)"
          />
        </div>
      </div>
      <p class="factory-directory-tip">提示：在此区域按 Ctrl+V，可直接粘贴 Excel 的 Factory Code、Factory 两列。</p>
    </section>

    <template #footer>
      <div class="factory-directory-footer">
        <span>将保存 {{ activeDraftCount }} 条映射</span>
        <div>
          <ElButton :disabled="saving" @click="$emit('update:modelValue', false)">取消</ElButton>
          <ElButton type="primary" :loading="saving" @click="submit">批量保存</ElButton>
        </div>
      </div>
    </template>
  </ElDrawer>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Delete, DocumentCopy, Plus } from '@element-plus/icons-vue'
import { ElMessage } from 'element-plus'

import type { FactoryDirectoryRecord } from '../ocTypes'
import {
  createFactoryDirectoryDraft,
  parseFactoryDirectoryClipboard,
  validateFactoryDirectoryDrafts,
  type FactoryDirectoryDraft,
} from './factoryDirectoryForm'

const props = defineProps<{
  modelValue: boolean
  factories: FactoryDirectoryRecord[]
  saving?: boolean
  deletingCode?: string
}>()

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  save: [payloads: FactoryDirectoryRecord[]]
  delete: [factory: FactoryDirectoryRecord]
}>()

const drafts = ref<FactoryDirectoryDraft[]>([createFactoryDirectoryDraft()])
const activeDraftCount = computed(() => drafts.value.filter(
  (draft) => draft.factory_code.trim() || draft.factory_name.trim(),
).length)

watch(() => props.modelValue, (visible) => {
  if (visible) drafts.value = [createFactoryDirectoryDraft()]
})

function addRow(): void {
  drafts.value.push(createFactoryDirectoryDraft())
}

function removeRow(index: number): void {
  drafts.value.splice(index, 1)
}

function applyExistingFactory(draft: FactoryDirectoryDraft): void {
  draft.factory_code = draft.factory_code.trim().toUpperCase()
  const existing = props.factories.find((factory) => factory.factory_code === draft.factory_code)
  if (existing) draft.factory_name = existing.factory_name
}

function appendClipboardRows(text: string): void {
  const incoming = parseFactoryDirectoryClipboard(text)
  if (!incoming.length) {
    ElMessage.warning('剪贴板中没有可识别的两列工厂数据。')
    return
  }
  const current = drafts.value.filter((draft) => draft.factory_code.trim() || draft.factory_name.trim())
  const byCode = new Map(current.map((draft) => [draft.factory_code.trim().toUpperCase(), draft]))
  incoming.forEach((draft) => {
    const existingDraft = byCode.get(draft.factory_code)
    if (draft.factory_code && existingDraft) {
      existingDraft.factory_name = draft.factory_name
      return
    }
    current.push(draft)
    if (draft.factory_code) byCode.set(draft.factory_code, draft)
  })
  drafts.value = current.length ? current : [createFactoryDirectoryDraft()]
  ElMessage.success(`已加入 ${incoming.length} 条工厂映射。`)
}

function handlePaste(event: ClipboardEvent): void {
  const text = event.clipboardData?.getData('text/plain') || ''
  if (!text.trim()) return
  event.preventDefault()
  appendClipboardRows(text)
}

async function pasteFromClipboard(): Promise<void> {
  try {
    appendClipboardRows(await navigator.clipboard.readText())
  } catch (_error) {
    ElMessage.warning('浏览器未允许直接读取剪贴板，请在表单区域按 Ctrl+V。')
  }
}

function submit(): void {
  const result = validateFactoryDirectoryDrafts(drafts.value)
  if (result.error) {
    ElMessage.warning(result.error)
    return
  }
  emit('save', result.items)
}
</script>

<style scoped>
.factory-directory-intro,
.factory-directory-section,
.factory-directory-footer {
  border: 1px solid #dce7e5;
  background: #fff;
}

.factory-directory-intro {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 20px;
  padding: 16px 18px;
  border-radius: 12px;
  background: linear-gradient(135deg, #f0faf8 0%, #fff 72%);
}

.factory-directory-intro strong,
.factory-directory-section h3 {
  color: #17332f;
}

.factory-directory-intro p,
.factory-directory-section p {
  margin: 5px 0 0;
  color: #70827f;
  font-size: 12px;
  line-height: 1.6;
}

.factory-directory-intro > span {
  flex: 0 0 auto;
  padding: 5px 9px;
  border-radius: 999px;
  color: #087e72;
  background: #daf3ee;
  font-size: 12px;
  font-weight: 700;
}

.factory-directory-section {
  margin-top: 14px;
  padding: 16px;
  border-radius: 12px;
}

.factory-directory-section > header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 13px;
}

.factory-directory-section h3 {
  margin: 0;
  font-size: 14px;
}

.factory-directory-list {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
  max-height: 156px;
  overflow: auto;
}

.factory-directory-item {
  display: grid;
  grid-template-columns: minmax(82px, auto) minmax(0, 1fr) 28px;
  gap: 10px;
  align-items: center;
  padding: 9px 11px;
  border-radius: 8px;
  background: #f5f8f8;
  color: #5d716d;
  font-size: 12px;
}

.factory-directory-item strong {
  color: #17332f;
}

.factory-directory-delete {
  color: #9aabaa;
  opacity: .45;
  transition: color .16s ease, opacity .16s ease, background-color .16s ease;
}

.factory-directory-item:hover .factory-directory-delete,
.factory-directory-delete:focus-visible {
  color: #d83f4c;
  opacity: 1;
  background: #fff0f1;
}

.factory-directory-empty {
  grid-column: 1 / -1;
  padding: 18px;
  color: #93a3a0;
  text-align: center;
}

.factory-directory-actions {
  display: flex;
  flex: 0 0 auto;
  gap: 8px;
}

.factory-draft-heading,
.factory-draft-row {
  display: grid;
  grid-template-columns: 28px minmax(150px, .8fr) minmax(210px, 1.2fr) 32px;
  gap: 10px;
  align-items: center;
}

.factory-draft-heading {
  padding: 0 0 7px;
  color: #81908e;
  font-size: 11px;
  font-weight: 700;
}

.factory-draft-list {
  display: grid;
  gap: 8px;
  max-height: 280px;
  overflow: auto;
  padding-right: 3px;
}

.factory-draft-row {
  padding: 7px;
  border: 1px solid #e1e9e8;
  border-radius: 9px;
  background: #fbfdfd;
  transition: border-color .16s ease, box-shadow .16s ease;
}

.factory-draft-row:focus-within {
  border-color: #61b9ae;
  box-shadow: 0 0 0 3px rgba(13, 143, 128, .09);
}

.factory-draft-index {
  color: #8b9a98;
  font-size: 12px;
  text-align: center;
}

.factory-option-code {
  display: inline-block;
  min-width: 82px;
  color: #1b3531;
  font-weight: 700;
}

.factory-option-name {
  color: #81908e;
}

.factory-directory-tip {
  padding-left: 38px;
}

.factory-directory-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 11px 14px;
  border-radius: 10px;
  color: #728481;
  font-size: 12px;
}

.factory-directory-footer > div {
  display: flex;
  gap: 8px;
}

@media (max-width: 720px) {
  .factory-directory-list {
    grid-template-columns: 1fr;
  }

  .factory-directory-section > header,
  .factory-directory-footer {
    align-items: stretch;
    flex-direction: column;
  }

  .factory-draft-heading {
    display: none;
  }

  .factory-draft-row {
    grid-template-columns: 28px minmax(0, 1fr) 32px;
  }

  .factory-draft-row :deep(.el-input) {
    grid-column: 2;
  }
}
</style>
