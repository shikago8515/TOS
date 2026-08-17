import { describe, expect, it } from 'vitest'

import type {
  AgentTaskRun,
  AgentThread,
  AgentThreadSummary,
  TaskRunStatus,
} from './tosAgentModel'
import {
  canSubmitMessage,
  createRequestCoordinator,
  deriveWorkspaceView,
  formatThreadUpdatedAt,
  hasUnsavedComposerInput,
  isRunBusy,
  loadPersistedThreadId,
  savePersistedThreadId,
  threadStatusLabel,
  upsertThreadSummary,
  validateComposerFiles,
} from './tosAgentPageController'

const threadId = 'a'.repeat(32)

function runFixture(status: TaskRunStatus): AgentTaskRun {
  return {
    runId: 'b'.repeat(32),
    threadId,
    messageId: 'c'.repeat(32),
    goal: '核对发票与参考表',
    attachmentIds: [],
    status,
    planVersion: 1,
    plan: null,
    toolCalls: [],
    artifacts: [],
    createdAt: '2026-08-14T00:00:00Z',
    updatedAt: '2026-08-14T00:00:01Z',
  }
}

function summaryFixture(
  threadIdValue: string,
  updatedAt: string,
  latestRunStatus: TaskRunStatus | null = null,
): AgentThreadSummary {
  return Object.freeze({
    threadId: threadIdValue,
    title: `会话 ${threadIdValue[0]}`,
    updatedAt,
    latestRunStatus,
  })
}

function threadFixture(overrides: Partial<AgentThread> = {}): AgentThread {
  return {
    threadId,
    title: '核对发票',
    messages: [],
    attachments: [],
    runs: [runFixture('awaiting_confirmation')],
    createdAt: '2026-08-17T09:00:00+08:00',
    updatedAt: '2026-08-17T10:00:00+08:00',
    ...overrides,
  }
}

function memoryStorage(initial: Record<string, string> = {}): Storage {
  const values = new Map(Object.entries(initial))
  return {
    get length() { return values.size },
    clear: () => values.clear(),
    getItem: (key) => values.get(key) ?? null,
    key: (index) => [...values.keys()][index] ?? null,
    removeItem: (key) => { values.delete(key) },
    setItem: (key, value) => { values.set(key, value) },
  }
}

describe('tosAgentPageController', () => {
  it('detects unsaved draft or files without treating whitespace as content', () => {
    expect(hasUnsavedComposerInput('   ', [])).toBe(false)
    expect(hasUnsavedComposerInput(' 核对 ', [])).toBe(true)
    expect(hasUnsavedComposerInput('', [new File(['x'], 'invoice.xlsx')])).toBe(true)
  })

  it('upserts, sorts, truncates and freezes safe thread summaries', () => {
    const sameTime = '2026-08-16T10:00:00+08:00'
    const summaries = Array.from({ length: 50 }, (_, index) => summaryFixture(
      (index + 1).toString(16).padStart(32, '0'),
      sameTime,
    ))

    const result = upsertThreadSummary(summaries, threadFixture())

    expect(result).toHaveLength(50)
    expect(result[0]).toEqual({
      threadId,
      title: '核对发票',
      updatedAt: '2026-08-17T10:00:00+08:00',
      latestRunStatus: 'awaiting_confirmation',
    })
    expect(Object.isFrozen(result)).toBe(true)
    expect(Object.isFrozen(result[0])).toBe(true)
  })

  it.each([
    [null, '暂无任务'],
    ['collecting', '收集材料'],
    ['analyzing', '分析中'],
    ['needs_input', '待补充'],
    ['awaiting_confirmation', '待确认'],
    ['running', '执行中'],
    ['succeeded', '已完成'],
    ['failed', '失败'],
    ['interrupted', '已中断'],
    ['cancelled', '已取消'],
  ] satisfies readonly (readonly [TaskRunStatus | null, string])[])(
    'maps history status %s to a fixed public label',
    (status, label) => expect(threadStatusLabel(status)).toBe(label),
  )

  it('formats history time deterministically and rejects invalid dates', () => {
    expect(formatThreadUpdatedAt('2026-08-17T10:00:00+08:00')).toBe('08月17日 10:00')
    expect(formatThreadUpdatedAt('not-a-date')).toBe('时间未知')
  })

  it('rejects delayed recovery and refresh work after user input or disposal', () => {
    const coordinator = createRequestCoordinator()
    const recovery = coordinator.beginRecovery()
    coordinator.invalidateForUserInput()
    expect(coordinator.accept(recovery)).toBe(false)

    const refresh = coordinator.beginRefresh()
    expect(coordinator.accept(refresh)).toBe(true)
    coordinator.dispose()
    expect(coordinator.accept(refresh)).toBe(false)
    expect(coordinator.accept(coordinator.beginRefresh())).toBe(false)
  })

  it('persists only a strict lower-case 32-character Thread id', () => {
    const storage = memoryStorage({
      'tos:agent:last-thread-id': threadId,
      confirmationToken: 'must-remain-unread',
    })
    expect(loadPersistedThreadId(storage)).toBe(threadId)

    storage.setItem('tos:agent:last-thread-id', 'A'.repeat(32))
    expect(loadPersistedThreadId(storage)).toBeNull()
    expect(storage.getItem('tos:agent:last-thread-id')).toBeNull()

    savePersistedThreadId(storage, threadId)
    expect(storage.getItem('tos:agent:last-thread-id')).toBe(threadId)
    expect(storage.getItem('confirmationToken')).toBe('must-remain-unread')
    savePersistedThreadId(storage, 'not-a-thread-id')
    expect(storage.getItem('tos:agent:last-thread-id')).toBeNull()
  })

  it('validates extension, count and duplicate basename before upload', () => {
    const allowed = [
      new File(['x'], 'invoice.xls'),
      new File(['x'], 'reference.xlsx'),
      new File(['x'], 'macro.xlsm'),
      new File(['x'], 'tc-invoice.PDF'),
    ]
    expect(validateComposerFiles(allowed)).toBeNull()
    expect(validateComposerFiles([new File(['x'], 'notes.txt')])).toBe(
      '仅支持 .xls、.xlsx、.xlsm 和 .pdf 文件。',
    )
    expect(validateComposerFiles([
      new File(['x'], 'Invoice.xlsx'),
      new File(['x'], 'invoice.xlsx'),
    ])).toBe('文件名不能重复，请移除重复文件后重试。')
    expect(validateComposerFiles(
      Array.from({ length: 21 }, (_, index) => new File(['x'], `${index}.xlsx`)),
    )).toBe('一次最多添加 20 个文件。')
  })

  it('blocks empty goals, busy runs, oversized selections and duplicate submission', () => {
    const file = new File(['x'], 'invoice.xlsx')
    expect(canSubmitMessage('  ', [file], null, false)).toBe(false)
    expect(canSubmitMessage('核对附件', [file], runFixture('analyzing'), false)).toBe(false)
    expect(canSubmitMessage('核对附件', [file], null, true)).toBe(false)
    expect(canSubmitMessage(
      '核对附件',
      Array.from({ length: 21 }, (_, index) => new File(['x'], `${index}.xlsx`)),
      null,
      false,
    )).toBe(false)
    expect(canSubmitMessage('核对附件', [], runFixture('needs_input'), false)).toBe(true)
    expect(isRunBusy('collecting')).toBe(true)
    expect(isRunBusy('analyzing')).toBe(true)
    expect(isRunBusy('running')).toBe(true)
    expect(isRunBusy('awaiting_confirmation')).toBe(false)
  })

  it.each([
    ['collecting', '收集材料', 'cancel'],
    ['analyzing', '分析中', 'cancel'],
    ['needs_input', '需要补充信息', 'add-input'],
    ['awaiting_confirmation', '等待确认', 'confirm'],
    ['running', '执行中', 'cancel'],
    ['succeeded', '已完成', 'download'],
    ['failed', '执行失败', 'revise'],
    ['interrupted', '执行已中断', 'replan'],
    ['cancelled', '已取消', 'replan'],
  ] satisfies readonly (readonly [TaskRunStatus, string, string])[])(
    'derives a safe public workspace view for %s',
    (status, label, primaryAction) => {
      const view = deriveWorkspaceView(runFixture(status), 1280)
      expect(view).toMatchObject({ label, primaryAction, executionPanelMode: 'sidebar' })
      expect(JSON.stringify(view)).not.toContain('continue')
      expect(JSON.stringify(view)).not.toContain('token')
    },
  )

  it('opens the narrow execution drawer for confirmation and keeps other states reachable', () => {
    expect(deriveWorkspaceView(runFixture('awaiting_confirmation'), 720)).toMatchObject({
      executionPanelMode: 'drawer-open',
      primaryAction: 'confirm',
    })
    expect(deriveWorkspaceView(runFixture('interrupted'), 720)).toMatchObject({
      executionPanelMode: 'drawer-closed',
      primaryAction: 'replan',
    })
    expect(deriveWorkspaceView(null, 720)).toMatchObject({
      label: '等待任务',
      executionPanelMode: 'drawer-closed',
      primaryAction: 'none',
    })
  })
})
