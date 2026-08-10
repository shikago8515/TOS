import type { FactoryDirectoryRecord } from '../ocTypes'

export interface FactoryDirectoryDraft extends FactoryDirectoryRecord {
  key: string
}

let draftSequence = 0

export function createFactoryDirectoryDraft(
  factoryCode = '',
  factoryName = '',
): FactoryDirectoryDraft {
  draftSequence += 1
  return {
    key: `factory-draft-${Date.now()}-${draftSequence}`,
    factory_code: factoryCode.trim().toUpperCase(),
    factory_name: factoryName.trim(),
  }
}

export function parseFactoryDirectoryClipboard(text: string): FactoryDirectoryDraft[] {
  return text
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((line) => line.split('\t'))
    .filter((cells) => cells.some((cell) => cell.trim()))
    .filter((cells, index) => {
      if (index !== 0) return true
      const codeHeader = cells[0]?.trim().toLowerCase().replace(/\s+/g, '')
      const nameHeader = cells[1]?.trim().toLowerCase().replace(/\s+/g, '')
      return codeHeader !== 'factorycode' || !['factory', 'factoryname'].includes(nameHeader)
    })
    .map((cells) => createFactoryDirectoryDraft(cells[0] || '', cells[1] || ''))
}

export function validateFactoryDirectoryDrafts(
  drafts: FactoryDirectoryDraft[],
): { items: FactoryDirectoryRecord[]; error: string } {
  const activeRows = drafts.filter((draft) => draft.factory_code.trim() || draft.factory_name.trim())
  if (!activeRows.length) return { items: [], error: '请至少填写一条工厂映射。' }

  const items: FactoryDirectoryRecord[] = []
  const seenCodes = new Set<string>()
  for (let index = 0; index < activeRows.length; index += 1) {
    const factoryCode = activeRows[index].factory_code.trim().toUpperCase()
    const factoryName = activeRows[index].factory_name.trim()
    if (!factoryCode || !factoryName) {
      return { items: [], error: `第 ${index + 1} 行需要同时填写 Factory Code 和 Factory。` }
    }
    if (seenCodes.has(factoryCode)) {
      return { items: [], error: `Factory Code ${factoryCode} 重复，请合并后再保存。` }
    }
    seenCodes.add(factoryCode)
    items.push({ factory_code: factoryCode, factory_name: factoryName })
  }
  return { items, error: '' }
}
