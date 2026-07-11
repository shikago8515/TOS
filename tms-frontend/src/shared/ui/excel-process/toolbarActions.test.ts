import { describe, expect, it } from 'vitest'

import { normalizeExcelToolbarActions } from './toolbarActions'
import type { ExcelToolbarAction } from './types'

function action(id: string, options: Partial<ExcelToolbarAction> = {}): ExcelToolbarAction {
  return {
    id,
    label: id,
    onClick: () => undefined,
    ...options,
  }
}

function actionIds(actions: readonly ExcelToolbarAction[]): string[] {
  return actions.map((item) => item.id)
}

describe('normalizeExcelToolbarActions', () => {
  it('moves the primary process action before reset and result downloads', () => {
    const actions = [
      action('reset'),
      action('download'),
      action('download-history-result'),
      action('process', { primary: true }),
    ]

    expect(actionIds(normalizeExcelToolbarActions(actions))).toEqual([
      'process',
      'reset',
      'download',
      'download-history-result',
    ])
  })

  it('filters hidden actions before sorting the visible toolbar actions', () => {
    const actions = [
      action('reset'),
      action('download', { visible: false }),
      action('download-history-result'),
      action('process', { primary: true }),
    ]

    expect(actionIds(normalizeExcelToolbarActions(actions))).toEqual([
      'process',
      'reset',
      'download-history-result',
    ])
  })

  it('keeps Eric auxiliary actions between reset and result downloads', () => {
    const actions = [
      action('reset'),
      action('final-data'),
      action('download'),
      action('download-history-result'),
      action('reconcile', { primary: true }),
    ]

    expect(actionIds(normalizeExcelToolbarActions(actions))).toEqual([
      'reconcile',
      'reset',
      'final-data',
      'download',
      'download-history-result',
    ])
  })

  it('preserves the relative order of unknown auxiliary actions', () => {
    const actions = [
      action('reset'),
      action('preview'),
      action('diagnostics'),
      action('download'),
      action('download-history-result'),
      action('process', { primary: true }),
    ]

    expect(actionIds(normalizeExcelToolbarActions(actions))).toEqual([
      'process',
      'reset',
      'preview',
      'diagnostics',
      'download',
      'download-history-result',
    ])
  })
})
