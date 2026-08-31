import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const source = readFileSync(new URL('./UserDiagnosticWorkspace.vue', import.meta.url), 'utf8')

describe('UserDiagnosticWorkspace narrow-screen source contract', () => {
  it('moves conversation controls below the subject and keeps every action visible', () => {
    expect(source).toContain('@media (max-width: 720px)')
    expect(source).toContain('.diagnostic-workspace { grid-template-rows: auto 34px minmax(0, 1fr) auto; }')
    expect(source).toContain('.diagnostic-header { display: grid; grid-template-columns: minmax(0, 1fr);')
    expect(source).toContain('.conversation-controls { display: grid; width: 100%; grid-template-columns: minmax(0, 1fr) 32px 30px;')
    expect(source).toContain('.conversation-controls select { width: 100%; min-width: 0; }')
  })

  it('keeps narrow-screen icon-only actions accessible by name', () => {
    expect(source).toContain('aria-label="新建管理员诊断会话"')
    expect(source).toContain('aria-label="归档当前管理员诊断会话"')
  })

  it('starts one durable turn stream with the selected filters and renders actual tool events', () => {
    expect(source).toContain('startMonitorConversationTurnRun(conversation.conversationId, {')
    expect(source).toContain('deviceId: props.scope.deviceId || undefined')
    expect(source).toContain('workspaceId: props.scope.workspaceId || undefined')
    expect(source).toContain('openMonitorConversationEventStream({')
    expect(source).toContain('applyMonitorConversationStreamEvent(streamState.value, event)')
    expect(source).toContain("event.type === 'turn.completed' || event.type === 'turn.failed'")
    expect(source).toContain("turn.content || answerFor(turn)?.text || '没有取得可展示的运行结果。'")
    expect(source).toContain('answerFor(turn)?.toolTrace.length')
    expect(source).toContain(':traces="pendingToolTraces"')
    expect(source).toContain(':model="streamModelExecution"')
    expect(source).toContain('modelExecutionFor(turn)')
    expect(source).not.toContain('prepareNaturalLanguageEvidence')
  })

  it('gates error-log download from trusted response metadata without browser source controls', () => {
    expect(source).toContain('isDownloadableMonitorErrorLogEvidence(inspectedAnswer.value?.evidenceRequest)')
    expect(source).toContain("? '下载模块报错日志'")
    expect(source).toContain("buildMonitorEvidenceErrorLogDownloadUrl(subjectUserId, requestId)")
    expect(source).not.toContain('buildMonitorEvidenceErrorLogDownloadUrl(subjectUserId, requestId,')
  })

  it('renders dynamic server-authorized helper log attachments, including zero-byte files, without a browser path', () => {
    expect(source).toContain('answerFor(turn)?.logFiles?.length')
    expect(source).toContain("file.status === 'pending' ? '正在接收日志附件'")
    expect(source).toContain(`<strong>{{ monitorLogFileSourceLabel(file) }}</strong>`)
    expect(source).toContain(`<template v-if="file.status === 'fulfilled'">{{ formatMonitorLogFileSize(file.sizeBytes) }} · {{ file.lineCount }} 行</template>`)
    expect(source).toContain("li[data-status='pending']")
    expect(source).toContain('isDownloadableMonitorLogFile(file)')
    expect(source).toContain('buildMonitorEvidenceLogFileDownloadUrl(subjectUserId, file.requestId)')
    expect(source).toContain('最多 20 MiB/份')
    expect(source).not.toContain('file.authorizePath')
    expect(source).not.toContain('file.localPath')
  })

  it('refreshes pending durable attachment manifests after the turn stream completes', () => {
    expect(source).toContain('schedulePendingLogFileRefresh(conversationId, parentSequence)')
    expect(source).toContain("(file as { status?: unknown }).status === 'pending'")
    expect(source).toContain('void loadTurns(conversationId, parentSequence, true)')
    expect(source).toContain('Math.min(15_000, 2_500 * (2 ** Math.min(logFileRefreshAttempts, 3)))')
    expect(source).toContain('cancelPendingLogFileRefresh()')
  })
})
