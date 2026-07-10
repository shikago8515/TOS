import type { ExcelToolbarAction } from './types'

function getActionOrder(action: ExcelToolbarAction): number {
  if (action.primary) return 0
  if (action.id === 'reset') return 1
  if (action.id === 'download') return 3
  if (action.id === 'download-history-result') return 4
  return 2
}

export function normalizeExcelToolbarActions(
  actions: readonly ExcelToolbarAction[],
): ExcelToolbarAction[] {
  return actions
    .filter((action) => action.visible !== false)
    .map((action, index) => ({ action, index }))
    .sort((left, right) => {
      const orderDiff = getActionOrder(left.action) - getActionOrder(right.action)
      return orderDiff === 0 ? left.index - right.index : orderDiff
    })
    .map((item) => item.action)
}
