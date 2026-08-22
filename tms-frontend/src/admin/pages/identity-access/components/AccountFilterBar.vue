<template>
  <section class="filter-bar">
    <label class="filter-bar__field">
      <span>{{ t('account.enterpriseEmail') }}</span>
      <ElInput
        v-model="filters.keyword"
        size="small"
        clearable
        :placeholder="t('account.enterpriseEmailPlaceholder')"
        @keyup.enter="emit('search')"
      >
        <template #prefix><ElIcon><Search /></ElIcon></template>
      </ElInput>
    </label>

    <label class="filter-bar__field">
      <span>{{ t('account.status') }}</span>
      <ElSelect v-model="filters.enabled" size="small" :placeholder="t('account.allStatuses')">
        <ElOption :label="t('account.allStatuses')" value="" />
        <ElOption :label="t('account.enabled')" value="true" />
        <ElOption :label="t('account.disabled')" value="false" />
      </ElSelect>
    </label>

    <label class="filter-bar__field">
      <span>{{ t('account.role') }}</span>
      <ElSelect v-model="filters.roleCode" size="small" clearable :placeholder="t('account.allRoles')">
        <ElOption v-for="role in roles" :key="role.code" :label="role.name" :value="role.code" />
      </ElSelect>
    </label>

    <label class="filter-bar__field">
      <span>{{ t('account.organization') }}</span>
      <ElSelect v-model="filters.tenantId" size="small" clearable :placeholder="t('account.allOrganizations')">
        <ElOption
          v-for="tenant in tenants"
          :key="tenant.id"
          :label="tenant.name"
          :value="tenant.id"
        />
      </ElSelect>
    </label>

    <div class="filter-bar__actions">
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

import type { IdentityRole, IdentityTenant } from '../../../api/identityAdminApi'
import type { AccountFilters } from '../identityAccessTypes'

defineProps<{
  tenants: IdentityTenant[]
  roles: IdentityRole[]
  loading: boolean
}>()

const filters = defineModel<AccountFilters>({ required: true })
const emit = defineEmits<{ search: []; reset: [] }>()
const { t } = useI18n()
</script>

<style scoped>
.filter-bar {
  display: grid;
  grid-template-columns: repeat(4, minmax(150px, 1fr)) auto;
  align-items: end;
  gap: 10px;
  padding: 9px 12px;
  border: 1px solid var(--el-border-color-lighter, #e3e9f1);
  border-radius: 10px;
  background: var(--el-bg-color, #fff);
}

.filter-bar__field { min-width: 0; }
.filter-bar__field > span {
  display: block;
  margin: 0 0 4px;
  color: #637086;
  font-size: 11px;
}
.filter-bar__field :deep(.el-input__wrapper),
.filter-bar__field :deep(.el-select__wrapper) { min-height: 32px; }

.filter-bar__actions { display: flex; gap: 6px; padding-bottom: 1px; }
.filter-bar__actions .el-button { min-width: 70px; height: 32px; margin-left: 0; }

@media (max-width: 1180px) {
  .filter-bar { grid-template-columns: repeat(2, minmax(180px, 1fr)); }
  .filter-bar__actions { grid-column: 1 / -1; }
}

@media (max-width: 640px) {
  .filter-bar { grid-template-columns: 1fr; }
  .filter-bar__actions { grid-column: auto; }
  .filter-bar__actions .el-button { flex: 1; }
}
</style>
