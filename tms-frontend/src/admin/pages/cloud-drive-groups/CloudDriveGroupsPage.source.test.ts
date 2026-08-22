import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const pageSource = readFileSync(new URL('./CloudDriveGroupsPage.vue', import.meta.url), 'utf8')
const componentFiles = [
  'SharedGroupsHeader.vue',
  'SharedGroupRail.vue',
  'SharedGroupOverview.vue',
  'SharedGroupMembersTable.vue',
  'SharedGroupEditorDrawer.vue',
]
const componentSources = componentFiles.map((fileName) => (
  readFileSync(new URL(`./components/${fileName}`, import.meta.url), 'utf8')
))

describe('CloudDriveGroupsPage source', () => {
  it('keeps the page as an orchestrator and delegates focused UI responsibilities', () => {
    expect(pageSource.split('\n').length).toBeLessThan(400)
    componentFiles.forEach((fileName) => {
      const componentName = fileName.replace('.vue', '')
      expect(pageSource).toContain(`import ${componentName}`)
      expect(pageSource).toContain(`<${componentName}`)
    })
  })

  it('uses built-in component icons and excludes purple styling', () => {
    const combinedSource = [pageSource, ...componentSources].join('\n')
    expect(combinedSource).not.toContain('<svg')
    expect(combinedSource).not.toMatch(/purple|violet|#8b5cf6|#7c3aed|#a855f7/i)
    expect(combinedSource).toContain("from '@element-plus/icons-vue'")
  })

  it('keeps only decision-relevant copy in the page surfaces', () => {
    const combinedSource = [pageSource, ...componentSources].join('\n')
    expect(combinedSource).not.toContain("t('sharedGroup.subtitle')")
    expect(combinedSource).not.toContain("t('sharedGroup.filesRule')")
    expect(combinedSource).toContain("t('sharedGroup.owner')")
    expect(combinedSource).toContain("t('sharedGroup.cloudPending')")
  })

  it('renders managed TOS avatars for both the owner summary and member rows', () => {
    const overviewSource = componentSources[2]
    const membersSource = componentSources[3]
    expect(overviewSource).toContain('<AdminUserAvatar')
    expect(membersSource).toContain('<AdminUserAvatar')
    expect(membersSource).toContain(':avatar-updated-at="readMember(row).avatarUpdatedAt"')
    expect(membersSource).not.toContain('<ElAvatar')
  })

  it('covers compact, mobile, dark-mode, and reduced-motion presentation', () => {
    const combinedSource = [pageSource, ...componentSources].join('\n')
    expect(pageSource).toContain(':global(html.dark)')
    expect(combinedSource).toContain('@media (max-width: 620px)')
    expect(combinedSource).toContain('@media (prefers-reduced-motion: reduce)')
    expect(combinedSource).toContain('detail-switch')
  })
})
