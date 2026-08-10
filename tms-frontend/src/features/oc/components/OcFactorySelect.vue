<template>
  <el-select
    :model-value="modelValue"
    class="oc-factory-select"
    filterable
    :clearable="clearable"
    :disabled="disabled"
    :loading="loading"
    :placeholder="placeholder"
    :aria-label="ariaLabel"
    @change="handleChange"
  >
    <el-option
      v-for="factory in factories"
      :key="factory.factory_code"
      :label="factoryLabel(factory)"
      :value="factory.factory_code"
      :disabled="!factory.is_active"
    >
      <span class="oc-factory-select__option-code">{{ factory.factory_code }}</span>
      <span class="oc-factory-select__option-name">{{ factory.factory_name }}</span>
    </el-option>
  </el-select>
</template>

<script setup lang="ts">
import type { OcFactoryRecord } from '../ocTypes'

interface OcFactorySelectProps {
  modelValue: string
  factories: readonly OcFactoryRecord[]
  loading?: boolean
  disabled?: boolean
  clearable?: boolean
  placeholder?: string
  ariaLabel?: string
}

const props = withDefaults(defineProps<OcFactorySelectProps>(), {
  loading: false,
  disabled: false,
  clearable: true,
  placeholder: '请选择 Factory Code',
  ariaLabel: 'Factory Code',
})

const emit = defineEmits<{
  'update:modelValue': [factoryCode: string]
  change: [factoryCode: string, factory: OcFactoryRecord | null]
}>()

function factoryLabel(factory: OcFactoryRecord): string {
  return `${factory.factory_code} - ${factory.factory_name}`
}

function handleChange(value: string): void {
  const factory = props.factories.find((option) => option.factory_code === value) ?? null
  emit('update:modelValue', value)
  emit('change', value, factory)
}
</script>

<style scoped>
.oc-factory-select {
  width: 100%;
  min-width: 180px;
}

.oc-factory-select__option-code {
  display: inline-block;
  min-width: 76px;
  color: var(--el-text-color-primary);
  font-weight: 600;
}

.oc-factory-select__option-name {
  color: var(--el-text-color-secondary);
}
</style>
