<template>
  <section class="oc-page">
    <header class="oc-page__header">
      <div class="oc-page__title">
        <h1>Factories</h1>
        <p>{{ factories.length.toLocaleString() }} 条记录</p>
      </div>
      <div class="oc-page__actions oc-page__actions--single">
        <ElButton type="primary" aria-label="新增工厂" @click="openCreateDialog">
          <AppIcon name="plus" />
          <span>新增工厂</span>
        </ElButton>
      </div>
    </header>

    <form class="oc-filters" role="search" @submit.prevent="applySearch">
      <ElInput
        v-model="search"
        class="oc-filter--search"
        clearable
        maxlength="128"
        placeholder="搜索 Factory Code / Factory Name"
        aria-label="搜索工厂代码或名称"
        :prefix-icon="Search"
        @clear="applySearch"
      />
      <ElButton type="primary" native-type="submit" :icon="Search">
        查询
      </ElButton>
      <ElButton :disabled="!search" @click="resetSearch">重置</ElButton>
      <ElButton
        circle
        title="刷新"
        aria-label="刷新工厂列表"
        @click="loadFactories"
      >
        <AppIcon name="refresh-cw" />
      </ElButton>
    </form>

    <ElAlert
      v-if="errorMessage"
      class="oc-page__alert"
      type="error"
      :title="errorMessage"
      show-icon
      :closable="false"
    />

    <div class="oc-table-frame">
      <ElTable
        v-loading="loading"
        :data="factories"
        row-key="factory_code"
        border
        stripe
        height="calc(100vh - 244px)"
        min-height="360"
        empty-text="暂无工厂数据"
      >
        <ElTableColumn prop="factory_code" label="Factory Code" min-width="150" sortable>
          <template #default="scope">
            <span class="oc-code-cell">{{ scope.row.factory_code }}</span>
          </template>
        </ElTableColumn>
        <ElTableColumn
          prop="factory_name"
          label="Factory Name"
          min-width="260"
          show-overflow-tooltip
          sortable
        />
        <ElTableColumn label="Active" width="128" align="center">
          <template #default="scope">
            <span class="oc-status-cell">
              <ElSwitch
                :model-value="scope.row.is_active"
                :loading="statusUpdatingCodes.has(scope.row.factory_code)"
                :disabled="statusUpdatingCodes.has(scope.row.factory_code)"
                :aria-label="factoryStatusLabel(scope.row)"
                inline-prompt
                active-text="启用"
                inactive-text="停用"
                @change="handleStatusChange(scope.row, $event)"
              />
            </span>
          </template>
        </ElTableColumn>
        <ElTableColumn prop="updated_at" label="Updated Time" min-width="190" sortable>
          <template #default="scope">
            {{ formatUpdatedTime(scope.row.updated_at) }}
          </template>
        </ElTableColumn>
        <ElTableColumn label="操作" width="88" fixed="right" align="center">
          <template #default="scope">
            <span class="oc-row-actions">
              <ElButton
                link
                type="primary"
                :icon="EditPen"
                title="改名"
                :aria-label="`修改 ${scope.row.factory_code} 名称`"
                @click="openEditDialog(scope.row)"
              />
            </span>
          </template>
        </ElTableColumn>
      </ElTable>
    </div>

    <ElDialog
      v-model="dialogVisible"
      :title="editingFactory ? '修改工厂名称' : '新增工厂'"
      width="min(520px, calc(100vw - 32px))"
      :close-on-click-modal="!saving"
      :close-on-press-escape="!saving"
    >
      <ElForm
        ref="formRef"
        id="factory-form"
        label-position="top"
        :model="form"
        :rules="factoryFormRules"
        @submit.prevent="saveFactory"
      >
        <ElFormItem label="Factory Code" prop="factoryCode">
          <ElInput
            v-model="form.factoryCode"
            maxlength="32"
            autocomplete="off"
            aria-label="Factory Code"
            :disabled="editingFactory !== null"
          />
        </ElFormItem>
        <ElFormItem label="Factory Name" prop="factoryName">
          <ElInput
            v-model="form.factoryName"
            maxlength="128"
            autocomplete="off"
            aria-label="Factory Name"
          />
        </ElFormItem>
      </ElForm>
      <template #footer>
        <ElButton :disabled="saving" @click="dialogVisible = false">取消</ElButton>
        <ElButton
          type="primary"
          native-type="submit"
          form="factory-form"
          :loading="saving"
        >
          保存
        </ElButton>
      </template>
    </ElDialog>
  </section>
</template>

<script setup lang="ts">
import { nextTick, onMounted, reactive, ref } from 'vue'
import { EditPen, Search } from '@element-plus/icons-vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import type { FormInstance, FormRules } from 'element-plus'

import {
  createOcFactory,
  listOcFactories,
  setOcFactoryActive,
  updateOcFactory,
} from '../../features/oc/ocApi'
import type { OcFactoryRecord } from '../../features/oc/ocTypes'
import { readErrorMessage } from '../../shared/api/backendClient'
import AppIcon from '../../shared/ui/AppIcon.vue'
import '../../features/oc/oc-page.scss'

interface FactoryForm {
  factoryCode: string
  factoryName: string
}

const factories = ref<OcFactoryRecord[]>([])
const loading = ref(false)
const saving = ref(false)
const errorMessage = ref('')
const search = ref('')
const dialogVisible = ref(false)
const editingFactory = ref<OcFactoryRecord | null>(null)
const statusUpdatingCodes = ref(new Set<string>())
const form = reactive<FactoryForm>({ factoryCode: '', factoryName: '' })
const formRef = ref<FormInstance>()
const factoryFormRules: FormRules<FactoryForm> = {
  factoryCode: [
    {
      required: true,
      whitespace: true,
      message: '请输入 Factory Code',
      trigger: ['blur', 'change'],
      transform: (value: string) => value.trim(),
    },
    {
      max: 32,
      message: 'Factory Code 不能超过 32 个字符',
      trigger: ['blur', 'change'],
      transform: (value: string) => value.trim(),
    },
  ],
  factoryName: [
    {
      required: true,
      whitespace: true,
      message: '请输入 Factory Name',
      trigger: ['blur', 'change'],
      transform: (value: string) => value.trim(),
    },
    {
      max: 128,
      message: 'Factory Name 不能超过 128 个字符',
      trigger: ['blur', 'change'],
      transform: (value: string) => value.trim(),
    },
  ],
}
let latestFactoryRequestId = 0

async function loadFactories(): Promise<void> {
  const requestId = ++latestFactoryRequestId
  loading.value = true
  errorMessage.value = ''
  try {
    const records = await listOcFactories(search.value, true)
    if (requestId !== latestFactoryRequestId) return
    factories.value = records
  } catch (error) {
    if (requestId !== latestFactoryRequestId) return
    factories.value = []
    errorMessage.value = readErrorMessage(error, '工厂数据加载失败。')
  } finally {
    if (requestId === latestFactoryRequestId) loading.value = false
  }
}

function applySearch(): void {
  void loadFactories()
}

function resetSearch(): void {
  search.value = ''
  void loadFactories()
}

function openCreateDialog(): void {
  editingFactory.value = null
  Object.assign(form, { factoryCode: '', factoryName: '' })
  dialogVisible.value = true
  void nextTick(() => formRef.value?.clearValidate())
}

function openEditDialog(factory: OcFactoryRecord): void {
  editingFactory.value = factory
  Object.assign(form, {
    factoryCode: factory.factory_code,
    factoryName: factory.factory_name,
  })
  dialogVisible.value = true
  void nextTick(() => formRef.value?.clearValidate())
}

async function saveFactory(): Promise<void> {
  if (saving.value) return

  const isValid = await formRef.value?.validate().catch(() => false)
  if (!isValid) return

  const factoryCode = form.factoryCode.trim().toUpperCase()
  const factoryName = form.factoryName.trim()
  if (!factoryCode || factoryCode.length > 32 || !factoryName || factoryName.length > 128) return

  saving.value = true
  try {
    if (editingFactory.value) {
      await updateOcFactory(editingFactory.value.factory_code, factoryName)
      ElMessage.success('工厂名称已更新。')
    } else {
      await createOcFactory({ factory_code: factoryCode, factory_name: factoryName })
      ElMessage.success('工厂已创建。')
    }
    dialogVisible.value = false
    await loadFactories()
  } catch (error) {
    ElMessage.error(readErrorMessage(error, '工厂保存失败。'))
  } finally {
    saving.value = false
  }
}

async function handleStatusChange(
  factory: OcFactoryRecord,
  nextValue: boolean | string | number,
): Promise<void> {
  if (statusUpdatingCodes.value.has(factory.factory_code)) return

  const isActive = Boolean(nextValue)
  if (!isActive) {
    try {
      await ElMessageBox.confirm(
        `停用 ${factory.factory_code} - ${factory.factory_name}？停用后该工厂不再出现在可选列表中，历史数据将保留。`,
        '停用工厂',
        { type: 'warning', confirmButtonText: '确认停用', cancelButtonText: '取消' },
      )
    } catch (error) {
      if (error === 'cancel' || error === 'close') return
      ElMessage.error(readErrorMessage(error, '停用确认失败。'))
      return
    }
  }

  statusUpdatingCodes.value.add(factory.factory_code)
  try {
    const updatedFactory = await setOcFactoryActive(factory.factory_code, isActive)
    const index = factories.value.findIndex(
      (entry) => entry.factory_code === updatedFactory.factory_code,
    )
    if (index >= 0) factories.value[index] = updatedFactory
    ElMessage.success(isActive ? '工厂已启用。' : '工厂已停用，历史数据已保留。')
  } catch (error) {
    ElMessage.error(readErrorMessage(error, isActive ? '工厂启用失败。' : '工厂停用失败。'))
  } finally {
    statusUpdatingCodes.value.delete(factory.factory_code)
  }
}

function formatUpdatedTime(value: string): string {
  const updatedAt = new Date(value)
  if (!value || Number.isNaN(updatedAt.getTime())) return value || '—'
  return updatedAt.toLocaleString('zh-CN', { hour12: false })
}

function factoryStatusLabel(factory: OcFactoryRecord): string {
  return `${factory.factory_code} 当前${factory.is_active ? '启用' : '停用'}，切换状态`
}

onMounted(loadFactories)
</script>
