<template>
  <section class="organization-filter-bar">
    <label class="organization-filter-bar__field organization-filter-bar__field--keyword">
      <span>{{ t('organization.keyword') }}</span>
      <ElInput
        v-model="filters.keyword"
        size="small"
        clearable
        :placeholder="t('organization.searchPlaceholder')"
        @keyup.enter="emit('search')"
      >
        <template #prefix><ElIcon><Search /></ElIcon></template>
      </ElInput>
    </label>

    <label class="organization-filter-bar__field">
      <span>{{ t('organization.status') }}</span>
      <ElSelect v-model="filters.enabled" size="small" :placeholder="t('account.allStatuses')">
        <ElOption :label="t('account.allStatuses')" value="" />
        <ElOption :label="t('organization.enabled')" value="true" />
        <ElOption :label="t('organization.disabled')" value="false" />
      </ElSelect>
    </label>

    <label class="organization-filter-bar__field">
      <span>{{ t('organization.type') }}</span>
      <ElSelect v-model="filters.type" size="small" :placeholder="t('organization.allTypes')">
        <ElOption :label="t('organization.allTypes')" value="" />
        <ElOption :label="t('organization.types.headquarters')" value="HEADQUARTERS" />
        <ElOption :label="t('organization.types.factory')" value="FACTORY" />
      </ElSelect>
    </label>

    <div class="organization-filter-bar__actions">
      <ElButton type="primary" size="small" :loading="loading" @click="emit('search')">
        <ElIcon><Search /></ElIcon>{{ t('account.search') }}
      </ElButton>
      <ElButton size="small" :disabled="loading" @click="emit('reset')">
        <ElIcon><RefreshLeft /></ElIcon>{{ t('account.reset') }}
      </ElButton>
    </div>
  </section>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { ElButton, ElIcon, ElInput, ElOption, ElSelect } from 'element-plus'
import { RefreshLeft, Search } from '@element-plus/icons-vue'

import type { OrganizationFilters } from '../organizationManagementTypes'

defineProps<{ loading: boolean }>()

const filters = defineModel<OrganizationFilters>({ required: true })
const emit = defineEmits<{ search: []; reset: [] }>()
const { t } = useI18n()
</script>

<style scoped>
.organization-filter-bar {
  display: grid;
  grid-template-columns: minmax(240px, 1.6fr) repeat(2, minmax(170px, 1fr)) auto;
  align-items: end;
  gap: 10px;
  padding: 9px 12px;
  border: 1px solid var(--el-border-color-lighter, #e3e9f1);
  border-radius: 10px;
  background: var(--el-bg-color, #fff);
}

.organization-filter-bar__field { min-width: 0; }
.organization-filter-bar__field > span { display: block; margin: 0 0 4px; color: #637086; font-size: 11px; }
.organization-filter-bar__field :deep(.el-input__wrapper),
.organization-filter-bar__field :deep(.el-select__wrapper) { min-height: 32px; }

.organization-filter-bar__actions { display: flex; gap: 6px; padding-bottom: 1px; }
.organization-filter-bar__actions .el-button { min-width: 70px; height: 32px; margin-left: 0; }

@media (max-width: 1000px) {
  .organization-filter-bar { grid-template-columns: repeat(2, minmax(180px, 1fr)); }
  .organization-filter-bar__field--keyword { grid-column: 1 / -1; }
  .organization-filter-bar__actions { grid-column: 1 / -1; }
}

@media (max-width: 640px) {
  .organization-filter-bar { grid-template-columns: 1fr; }
  .organization-filter-bar__field--keyword,
  .organization-filter-bar__actions { grid-column: auto; }
  .organization-filter-bar__actions .el-button { flex: 1; }
}
</style>
