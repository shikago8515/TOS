import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

const pageSource = readFileSync(
  fileURLToPath(new URL('./DatabaseFactoriesPage.vue', import.meta.url)),
  'utf8',
)

describe('DatabaseFactoriesPage source', () => {
  it('provides searchable factory records and complete data states', () => {
    expect(pageSource).toContain('@submit.prevent="applySearch"')
    expect(pageSource).toContain('listOcFactories(search.value, true)')
    expect(pageSource).toContain('v-loading="loading"')
    expect(pageSource).toContain('v-if="errorMessage"')
    expect(pageSource).toContain('empty-text="暂无工厂数据"')
    expect(pageSource).toContain('prop="factory_code"')
    expect(pageSource).toContain('prop="factory_name"')
    expect(pageSource).toContain('prop="updated_at"')
  })

  it('supports create and rename while keeping an existing code read-only', () => {
    expect(pageSource).toContain('<ElDialog')
    expect(pageSource).toContain('id="factory-form"')
    expect(pageSource).toContain(':rules="factoryFormRules"')
    expect(pageSource).toContain('<ElFormItem label="Factory Code" prop="factoryCode">')
    expect(pageSource).toContain('<ElFormItem label="Factory Name" prop="factoryName">')
    expect(pageSource).not.toContain('<form id="factory-form"')
    expect(pageSource).toContain('createOcFactory')
    expect(pageSource).toContain('updateOcFactory')
    expect(pageSource).toContain(':disabled="editingFactory !== null"')
    expect(pageSource).toContain('if (saving.value) return')
    expect(pageSource).toContain('aria-label="Factory Code"')
    expect(pageSource).toContain('aria-label="Factory Name"')
  })

  it('uses an accessible switch and confirms deactivation keeps history', () => {
    expect(pageSource).toContain('<ElSwitch')
    expect(pageSource).toContain('setOcFactoryActive')
    expect(pageSource).toContain('历史数据将保留')
    expect(pageSource).toContain('if (statusUpdatingCodes.value.has(factory.factory_code)) return')
    expect(pageSource).toContain(':aria-label="factoryStatusLabel(scope.row)"')
  })

  it('uses the shared OC work surface and existing icon component', () => {
    expect(pageSource).toContain('class="oc-page"')
    expect(pageSource).toContain("import AppIcon from '../../shared/ui/AppIcon.vue'")
    expect(pageSource).not.toContain('<svg')
  })
})
