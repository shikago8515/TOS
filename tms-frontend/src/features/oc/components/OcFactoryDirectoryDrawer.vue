<template>
  <ElDrawer :model-value="modelValue" title="管理工厂" size="420px" append-to-body @update:model-value="$emit('update:modelValue', $event)">
    <p class="factory-drawer-copy">Factory Code 是唯一标识；选择后，Factory 会自动填充。</p>
    <div class="factory-directory-list">
      <div v-for="factory in factories" :key="factory.factory_code" class="factory-directory-row">
        <strong>{{ factory.factory_code }}</strong><span>{{ factory.factory_name }}</span>
      </div>
    </div>
    <div class="factory-create-panel">
      <h3>添加新工厂</h3>
      <ElForm label-position="top">
        <ElFormItem label="Factory Code" required>
          <ElInput v-model="factoryCode" maxlength="64" placeholder="例如 2LP001" />
        </ElFormItem>
        <ElFormItem label="Factory" required>
          <ElInput v-model="factoryName" maxlength="255" placeholder="输入工厂名称" />
        </ElFormItem>
      </ElForm>
      <ElButton type="primary" :loading="saving" @click="submit">添加工厂</ElButton>
    </div>
  </ElDrawer>
</template>

<script setup lang="ts">
import { ref, watch } from 'vue'
import { ElMessage } from 'element-plus'

import type { FactoryDirectoryRecord } from '../ocTypes'

const props = defineProps<{
  modelValue: boolean
  factories: FactoryDirectoryRecord[]
  saving?: boolean
}>()

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  create: [payload: FactoryDirectoryRecord]
}>()

const factoryCode = ref('')
const factoryName = ref('')

watch(() => props.modelValue, (visible) => {
  if (!visible) return
  factoryCode.value = ''
  factoryName.value = ''
})

function submit(): void {
  const code = factoryCode.value.trim().toUpperCase()
  const name = factoryName.value.trim()
  if (!code || !name) {
    ElMessage.warning('请填写 Factory Code 和 Factory。')
    return
  }
  emit('create', { factory_code: code, factory_name: name })
}
</script>
