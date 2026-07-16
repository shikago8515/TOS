import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

function readWorkspaceSource(relativePath: string): string {
  return readFileSync(fileURLToPath(new URL(relativePath, import.meta.url)), 'utf8').replace(/\r\n/g, '\n')
}

describe('concurrent automation page polling', () => {
  it('pauses hidden Ticket and Infor Nexus Auto Add health polling without stopping their runs', () => {
    for (const relativePath of [
      './WebAutomationScenarioPage.vue',
      '../infornexus-auto-add/components/InfornexusAutoAddWorkspace.vue',
    ]) {
      const source = readWorkspaceSource(relativePath)

      expect(source).toContain('onActivated')
      expect(source).toContain('onDeactivated')
      expect(source).toContain('scenarioViewActive.value = false')
      expect(source).toContain('stopActiveRunStatePolling()')
      expect(source).toContain('if (!scenarioViewActive.value || activeRunStateTimer !== null) return')
      expect(source).not.toMatch(/onDeactivated\([\s\S]{0,220}stopActiveApp/)
    }
  })

  it('refreshes only the returning page so its independent run state is restored', () => {
    for (const relativePath of [
      './WebAutomationScenarioPage.vue',
      '../infornexus-auto-add/components/InfornexusAutoAddWorkspace.vue',
    ]) {
      const source = readWorkspaceSource(relativePath)

      expect(source).toMatch(/onActivated\(\(\) => \{\s*scenarioViewActive\.value = true\s*void refreshExecutorState\(true\)/)
    }
  })
})
