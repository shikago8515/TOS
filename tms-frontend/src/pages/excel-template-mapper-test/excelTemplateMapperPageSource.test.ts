import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const source = readFileSync(
  fileURLToPath(new URL('./ExcelTemplateMapperTestPage.vue', import.meta.url)),
  'utf8',
)

describe('ExcelTemplateMapperTestPage mapping safety', () => {
  it('binds processing to a current inspected context', () => {
    expect(source).toContain('templateSourceMode')
    expect(source).toContain('inspectedMappingContextKey')
    expect(source).toContain('inspectionGeneration')
    expect(source).toContain('isInspectionResponseCurrent')
    expect(source).toMatch(/inspectedMappingContextKey\.value === currentMappingContextKey\.value/)
  })

  it('does not restore the legacy global mapping cache', () => {
    expect(source).not.toContain('excelTemplateMapperStorageKey')
    expect(source).not.toContain('loadMappingsFromLocalStorage')
  })
})
