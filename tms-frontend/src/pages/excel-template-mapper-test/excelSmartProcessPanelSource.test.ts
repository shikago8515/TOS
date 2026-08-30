import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

const source = readFileSync(
  fileURLToPath(new URL('./ExcelSmartProcessPanel.vue', import.meta.url)),
  'utf8',
)

describe('ExcelSmartProcessPanel archive polling source', () => {
  it('starts a fresh polling window when persisted jobs are restored', () => {
    expect(source).toMatch(
      /pendingJob\.historyModuleId,\s*Date\.now\(\),\s*index === 0,/,
    )
    expect(source).not.toMatch(
      /pendingJob\.historyModuleId,\s*pendingJob\.startedAt,\s*index === 0,/,
    )
  })

  it('passes the selected detection scope to the backend', () => {
    expect(source).toContain('v-model="preferredModuleId"')
    expect(source).toMatch(/preferredModuleId:\s*preferredModuleId\.value \|\| undefined/)
  })

  it('keeps an output filename when the backend only returns structured result_file', () => {
    expect(source).toContain(
      "outputFile: response?.output_file ?? metadata.resultFile?.filename ?? ''",
    )
  })
})
