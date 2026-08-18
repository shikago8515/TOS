export interface AgentMessageBlock {
  readonly kind: 'paragraph' | 'list'
  readonly items: readonly string[]
}

const listItemPattern = /^(?:\d+[.、]|[-*])\s*(.+)$/

export function presentAgentMessage(content: string): readonly AgentMessageBlock[] {
  const lines = content
    .replace(/\\r?n/g, '\n')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map(cleanVisibleText)

  const blocks: AgentMessageBlock[] = []
  let listItems: string[] = []

  const flushList = (): void => {
    if (listItems.length > 0) blocks.push({ kind: 'list', items: listItems })
    listItems = []
  }

  for (const line of lines) {
    if (!line) {
      flushList()
      continue
    }
    const listMatch = line.match(listItemPattern)
    if (listMatch) {
      listItems.push(listMatch[1].trim())
      continue
    }
    flushList()
    blocks.push({ kind: 'paragraph', items: [line] })
  }
  flushList()
  return blocks
}

function cleanVisibleText(value: string): string {
  return value.trim().replace(/\*\*/g, '').replace(/`/g, '')
}
