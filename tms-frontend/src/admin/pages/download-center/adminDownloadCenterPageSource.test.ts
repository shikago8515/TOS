import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const pageSource = readFileSync(new URL('./AdminDownloadCenterPage.vue', import.meta.url), 'utf8')
const panelSource = readFileSync(
  new URL('./DownloadCenterRetentionPanel.vue', import.meta.url),
  'utf8',
)

describe('AdminDownloadCenterPage source', () => {
  it('keeps automatic cleanup in a left overlay drawer outside normal page flow', () => {
    expect(pageSource).toContain('class="retention-rail-trigger"')
    expect(pageSource).toContain('v-if="!retentionDrawerVisible"')
    expect(pageSource).toContain('class="retention-rail-trigger__label"')
    expect(pageSource).toContain('v-model="retentionDrawerVisible"')
    expect(pageSource).toContain('direction="ltr"')
    expect(pageSource).toContain('modal-class="retention-drawer-overlay"')
    expect(pageSource).toContain(':modal="true"')
    expect(pageSource).toContain(':lock-scroll="false"')
    expect(pageSource).toContain(':close-on-click-modal="true"')
    expect(pageSource).toContain('append-to-body')
    expect(pageSource).toContain('position: absolute')
    expect(pageSource).toContain('width: 32px')
    expect(pageSource).toContain('height: 32px')
    expect(pageSource).toContain('bottom: 62px')
    expect(pageSource).not.toContain('writing-mode: vertical-rl')
    expect(pageSource).not.toContain('<DownloadCenterRetentionPanel class=')
  })

  it('uses the mode-aware download-center boundary and avoids hard-coded cross-origin requests', () => {
    expect(pageSource).toContain(
      '<DownloadCenterWorkspace :key="refreshKey" admin-mode backend-target="remote" />',
    )
    expect(pageSource).not.toContain('backend-target="local"')
  })

  it('renders retention status and settings inside the drawer without another dialog', () => {
    expect(panelSource).toContain('<el-tab-pane label="运行状态" name="status">')
    expect(panelSource).toContain('<el-tab-pane label="策略设置" name="settings">')
    expect(panelSource).toContain("activePane.value = 'settings'")
    expect(panelSource).toContain('formatRetentionRunSummary(lastRun.value)')
    expect(panelSource).toContain('scheduleStatusPoll()')
    expect(panelSource).toContain('保存设置只会重新安排下次扫描，不会立即删除')
    expect(panelSource).not.toContain('<el-dialog')
  })
})
