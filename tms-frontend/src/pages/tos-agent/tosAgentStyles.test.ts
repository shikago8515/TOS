import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

const styles = readFileSync(new URL('./tos-agent.scss', import.meta.url), 'utf8')

describe('TOS Agent responsive layout styles', () => {
  it('keeps the narrow workspace in a bounded single-column grid', () => {
    const narrowRules = styles.slice(styles.indexOf('@media (max-width: 1023px)'))

    expect(narrowRules).toContain(
      '.tos-agent-workspace { grid-template-columns: minmax(0, 1fr); grid-template-rows: minmax(0, 1fr) 0; row-gap: 0; }',
    )
    expect(narrowRules).toContain(
      '.tos-agent-workspace__conversation { grid-template-rows: minmax(0, 1fr) auto; height: 100%; min-height: 0; }',
    )
    expect(narrowRules).toContain(
      '.agent-execution-panel { position: fixed; inset: 76px 12px 12px auto; z-index: 19; width: min(380px, calc(100vw - 24px)); height: auto;',
    )
    expect(narrowRules).not.toContain('.tos-agent-workspace { display: block; }')
  })
})
