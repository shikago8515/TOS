import { describe, expect, it } from 'vitest'

import {
  buildGlobalAssistantFacts,
  canRequestBoundRunEvidence,
  canRequestRunEvidence,
  candidateDescription,
  globalToolDetail,
  globalToolLabel,
  formatMonitorLogFileSize,
  isDownloadableMonitorErrorLogEvidence,
  isDownloadableMonitorLogFile,
  localDateBoundary,
  monitorErrorLogSourceKind,
  monitorLogFileSourceLabel,
  monitorLogFileStatusLabel,
} from './globalRunAssistantModel'
import type {
  GlobalRunAssistantCandidate,
  GlobalRunAssistantSummary,
  GlobalRunAssistantToolTrace,
  RunObserverRun,
  MonitorLogFileAttachment,
} from './runMonitorTypes'

describe('global run assistant presentation model', () => {
  it('projects factual totals without inventing telemetry', () => {
    const summary = {
      totalRuns: 12,
      failureRuns: 3,
    } as GlobalRunAssistantSummary

    expect(buildGlobalAssistantFacts(summary)).toEqual([
      { label: '运行总数', value: '12', tone: 'neutral' },
      { label: '需要关注', value: '3', tone: 'danger' },
      { label: '其余运行', value: '9', tone: 'success' },
    ])
  })

  it('describes candidates and tool results from bounded response fields', () => {
    const candidate = {
      userId: 'user-jane',
      name: 'Jane',
      deviceIds: ['device-a', 'device-b'],
      workspaceIds: ['workspace-a'],
    } as GlobalRunAssistantCandidate
    const trace = {
      tool: 'aggregate_user_failures',
      status: 'succeeded',
      count: null,
      failureRuns: 2,
    } satisfies GlobalRunAssistantToolTrace

    expect(candidateDescription(candidate)).toBe('2 台设备 · 1 个工作区')
    expect(globalToolLabel(trace)).toBe('汇总错误')
    expect(globalToolDetail(trace)).toBe('2 次需关注')
    expect(globalToolLabel({ ...trace, tool: 'analyze_helper_evidence' })).toBe('分析日志证据')
  })

  it('labels diagnostics and exact module error tools without accepting unsafe sources', () => {
    const base = {
      status: 'fulfilled', count: null, failureRuns: null,
    } satisfies Omit<GlobalRunAssistantToolTrace, 'tool'>

    expect(globalToolLabel({ ...base, tool: 'request_error_log', component: 'electron.diagnostics' }))
      .toBe('读取诊断日志')
    expect(globalToolLabel({ ...base, tool: 'analyze_helper_evidence', component: 'electron.diagnostics' }))
      .toBe('分析诊断日志')
    expect(globalToolLabel({ ...base, tool: 'request_run_evidence', component: 'automation.shipping-automation_2.invoice' }))
      .toBe('读取模块报错日志')
    expect(globalToolLabel({ ...base, tool: 'analyze_error_log', component: 'automation.shipping-automation_2.invoice' }))
      .toBe('分析模块报错日志')
    expect(globalToolLabel({ ...base, tool: 'request_run_evidence', component: 'automation../private' }))
      .toBe('请求日志证据')
    expect(monitorErrorLogSourceKind('automation.launcher')).toBe('')
    expect(monitorErrorLogSourceKind('automation.C:\\private')).toBe('')
    expect(monitorErrorLogSourceKind(`automation.${'x'.repeat(97)}`)).toBe('')
  })

  it('only enables downloads for a fulfilled exact error-only evidence source', () => {
    const request = {
      requestId: 'evidence-1',
      status: 'fulfilled',
      reason: '',
      canonicalRunKey: 'a'.repeat(64),
      runId: 'run-1',
      component: 'automation.shipping-automation',
      logScope: 'errors_only',
      returnedBytes: 64,
      hasMore: false,
      errorLogExport: {
        available: true,
        sourceId: 'automation.shipping-automation',
        format: 'log',
        errorOnly: true,
        lineCount: 1,
        sha256: 'a'.repeat(64),
        expiresAt: '2026-08-30T08:10:00Z',
      },
    }

    expect(isDownloadableMonitorErrorLogEvidence(request)).toBe(true)
    expect(isDownloadableMonitorErrorLogEvidence({ ...request, component: 'electron.diagnostics' })).toBe(false)
    expect(isDownloadableMonitorErrorLogEvidence({ ...request, logScope: 'all' })).toBe(false)
    expect(isDownloadableMonitorErrorLogEvidence({ ...request, status: 'pending' })).toBe(false)
    expect(isDownloadableMonitorErrorLogEvidence({
      ...request,
      component: 'electron.diagnostics',
      errorLogExport: { ...request.errorLogExport, sourceId: 'electron.diagnostics' },
    })).toBe(true)
    expect(isDownloadableMonitorErrorLogEvidence({
      ...request,
      component: 'automation.launcher',
      errorLogExport: { ...request.errorLogExport, sourceId: 'automation.launcher' },
    })).toBe(false)
  })

  it('enables any safe dynamic automation attachment, including a zero-byte log', () => {
    const file = {
      requestId: 'abcdef12-3456-4789-8abc-def012345678',
      sourceId: 'automation.shipping-automation-demo-local-cache.err',
      status: 'fulfilled',
      reason: '',
      filename: 'shipping-automation-demo-local-cache-3.32.err.log',
      contentType: 'text/plain; charset=utf-8',
      lineCount: 0,
      sizeBytes: 0,
      sha256: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
      truncated: false,
      redacted: true,
      expiresAt: '2099-08-30T08:10:00Z',
    } satisfies MonitorLogFileAttachment

    expect(isDownloadableMonitorLogFile(file)).toBe(true)
    expect(monitorLogFileSourceLabel(file)).toBe('shipping-automation-demo-local-cache-3.32.err.log')
    expect(monitorLogFileStatusLabel(file)).toBe('可下载')
    expect(formatMonitorLogFileSize(file.sizeBytes)).toBe('0 B')
    expect(isDownloadableMonitorLogFile({
      ...file,
      sourceId: 'automation.other',
      filename: '新增 模块日志.log',
    })).toBe(true)
    expect(isDownloadableMonitorLogFile({ ...file, sourceId: 'automation../private' })).toBe(false)
    expect(isDownloadableMonitorLogFile({ ...file, filename: '../private.log' })).toBe(false)
    expect(isDownloadableMonitorLogFile({ ...file, redacted: false })).toBe(false)
    expect(isDownloadableMonitorLogFile({ ...file, sizeBytes: 20 * 1024 * 1024 + 1 })).toBe(false)
    expect(isDownloadableMonitorLogFile({ ...file, expiresAt: '2020-01-01T00:00:00Z' })).toBe(false)
    expect(monitorLogFileStatusLabel({ ...file, status: 'pending', reason: 'helper_timeout' }))
      .toBe('上传中 · 等待小助手')
    expect(monitorLogFileStatusLabel({ ...file, status: 'unavailable', reason: 'source_file_missing' }))
      .toBe('本机尚未生成')
  })

  it('gates evidence to canonical run keys and creates timezone-aware date bounds', () => {
    expect(canRequestRunEvidence({ canonicalRunKey: 'a'.repeat(64) } as RunObserverRun)).toBe(true)
    expect(canRequestRunEvidence({ canonicalRunKey: 'run-1' } as RunObserverRun)).toBe(false)
    expect(localDateBoundary('2026-08-20')).toMatch(/^2026-08-/)
    expect(localDateBoundary('2026-08-20', true)).toContain('T15:59:59.999Z')
    expect(localDateBoundary('not-a-date')).toBeUndefined()
  })

  it('requires the run to belong to the selected user active helper', () => {
    const run = {
      canonicalRunKey: 'a'.repeat(64),
      deviceId: 'device-admin',
      ownerUserId: 'user-admin',
    } as RunObserverRun
    const devices = [
      { deviceId: 'device-admin', userId: 'user-admin', status: 'ACTIVE' },
      { deviceId: 'device-lupen', userId: 'user-lupen', status: 'REVOKED' },
    ]

    expect(canRequestBoundRunEvidence(run, devices, 'user-admin')).toBe(true)
    expect(canRequestBoundRunEvidence(run, devices, 'user-lupen')).toBe(false)
    expect(canRequestBoundRunEvidence({ ...run, deviceId: '' }, devices, 'user-admin')).toBe(false)
  })
})
