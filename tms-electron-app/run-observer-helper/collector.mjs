import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import { createInterface } from 'node:readline'

import { publicSourceRegistry } from './registry.mjs'

const FORBIDDEN_REQUEST_KEY = /path|file|sql|url|uri|dsn|command|shell|bucket|object.?key|signed/i
const SECRET_VALUE = /(?:Bearer\s+[A-Za-z0-9._~+/=-]{8,}|(?:token|password|secret|api[_-]?key|cookie|authorization)\s*[=:]\s*[^\s,;]+|([?&](?:token|sign|signature|password|secret|key)=)[^&#\s]+)/ig
const ALLOWED_DIRECTIONS = new Set(['before', 'after', 'both'])
const MAX_LINES_PER_PAGE = 5000
const MAX_BYTES_PER_PAGE = 2 * 1024 * 1024

export async function collectEvidencePage(request, options) {
  const normalized = validateEvidenceRequest(request, options.instanceId)
  const source = (options.sources || []).find((candidate) => (
    candidate.sourceId === normalized.component || candidate.component === normalized.component
  ))
  if (!source) return statusResponse(normalized.requestId, 'unavailable', 'component_not_registered')
  const resolved = await resolveAllowedSource(source, options.allowedRoots || [])
  if (!resolved) return statusResponse(normalized.requestId, 'denied', 'source_not_allowed')

  const sourceInfo = await stat(resolved)
  const sourceVersion = createHash('sha256')
    // Appends must not invalidate an active investigation cursor. Rotation
    // changes the file identity/birth time and is rejected as a stale cursor.
    .update(`${resolved}\0${sourceInfo.dev}\0${sourceInfo.ino}\0${sourceInfo.birthtimeMs}`)
    .digest('hex')
    .slice(0, 24)
  const defaultOffset = normalized.direction === 'after' ? 0 : Number.MAX_SAFE_INTEGER
  const cursor = decodeCursor(normalized.cursor, source.sourceId, sourceVersion, defaultOffset)
  const scan = await scanEvidenceWindow(resolved, source.sourceId, normalized, cursor.offset)
  const selected = scan.lines
  const returnedBytes = scan.returnedBytes

  const selectedIndexes = selected.map((line) => line._index)
  const minimumSelected = selectedIndexes.length ? Math.min(...selectedIndexes) : cursor.offset
  const maximumSelected = selectedIndexes.length ? Math.max(...selectedIndexes) : cursor.offset - 1
  const previousCursor = !selectedIndexes.length || !scan.hasEarlier || minimumSelected <= 0
    ? '' : encodeCursor(source.sourceId, sourceVersion, minimumSelected)
  const nextCursor = !selectedIndexes.length || !scan.hasLater
    ? '' : encodeCursor(source.sourceId, sourceVersion, maximumSelected + 1)

  return {
    requestId: normalized.requestId,
    status: 'fulfilled',
    nextCursor,
    previousCursor,
    hasMore: scan.hasEarlier || scan.hasLater,
    returnedBytes,
    evidence: {
      source: publicSourceRegistry([source])[0],
      lines: selected.map(({ _index, ...line }) => line),
      refs: [],
      sourceTruncated: false,
    },
  }
}

export function validateEvidenceRequest(request, expectedInstanceId) {
  if (!request || typeof request !== 'object' || Array.isArray(request)) throw new TypeError('request_invalid')
  for (const key of Object.keys(request)) {
    if (FORBIDDEN_REQUEST_KEY.test(key)) throw new TypeError(`request_field_denied:${key}`)
  }
  const allowedKeys = new Set([
    'requestId', 'instanceId', 'runId', 'attemptId', 'stepId', 'component', 'timeRange',
    'before', 'after', 'cursor', 'direction', 'maxLines', 'maxBytes', 'query',
  ])
  const unknown = Object.keys(request).find((key) => !allowedKeys.has(key))
  if (unknown) throw new TypeError(`request_field_unknown:${unknown}`)
  const requestId = requireId(request.requestId, 'requestId')
  const instanceId = requireId(request.instanceId, 'instanceId')
  if (instanceId !== expectedInstanceId) throw new TypeError('instance_mismatch')
  const direction = String(request.direction || 'both')
  if (!ALLOWED_DIRECTIONS.has(direction)) throw new TypeError('direction_invalid')
  return {
    requestId,
    instanceId,
    runId: optionalId(request.runId),
    attemptId: optionalId(request.attemptId),
    stepId: optionalId(request.stepId),
    component: requireId(request.component, 'component'),
    timeRange: normalizeTimeRange(request.timeRange, request.after, request.before),
    cursor: String(request.cursor || '').slice(0, 1024),
    direction,
    maxLines: Math.min(MAX_LINES_PER_PAGE, Math.max(1, Math.trunc(Number(request.maxLines) || 500))),
    maxBytes: Math.min(MAX_BYTES_PER_PAGE, Math.max(4096, Math.trunc(Number(request.maxBytes) || 256 * 1024))),
    query: String(request.query || '').slice(0, 512),
  }
}

function normalizeTimeRange(timeRange, after, before) {
  if (timeRange != null && (typeof timeRange !== 'object' || Array.isArray(timeRange))) throw new TypeError('timeRange_invalid')
  const unknown = timeRange && Object.keys(timeRange).find((key) => !['start', 'end', 'after', 'before'].includes(key))
  if (unknown || (timeRange && Object.keys(timeRange).some((key) => FORBIDDEN_REQUEST_KEY.test(key)))) {
    throw new TypeError('timeRange_field_denied')
  }
  const start = String(timeRange?.start || timeRange?.after || after || '').slice(0, 64)
  const end = String(timeRange?.end || timeRange?.before || before || '').slice(0, 64)
  for (const value of [start, end]) {
    if (value && !Number.isFinite(Date.parse(value))) throw new TypeError('timeRange_invalid')
  }
  return { start, end }
}

async function resolveAllowedSource(source, allowedRoots) {
  try {
    const resolved = await realpath(path.resolve(source.localPath))
    if (!(await stat(resolved)).isFile()) return ''
    for (const root of allowedRoots.slice(0, 16)) {
      try {
        const resolvedRoot = await realpath(path.resolve(root))
        if (resolved === resolvedRoot || resolved.startsWith(`${resolvedRoot}${path.sep}`)) return resolved
      } catch { /* optional root */ }
    }
    return ''
  } catch { return '' }
}

async function scanEvidenceWindow(file, sourceId, request, cursorOffset) {
  const before = []
  const after = []
  let beforeBytes = 0
  let afterBytes = 0
  let hasEarlier = false
  let hasLater = false
  let lineIndex = 0
  const input = createReadStream(file, { encoding: 'utf8' })
  const reader = createInterface({ input, crlfDelay: Infinity })
  try {
    for await (const rawLine of reader) {
      const index = lineIndex++
      if (!lineMatches(rawLine, request)) continue
      const line = evidenceLine(rawLine, sourceId, index)
      const bytes = Buffer.byteLength(JSON.stringify(line), 'utf8') + 1
      if (bytes > request.maxBytes) continue

      if (index < cursorOffset) {
        if (request.direction === 'after') {
          hasEarlier = true
          continue
        }
        before.push({ ...line, _index: index, _bytes: bytes })
        beforeBytes += bytes
        while (before.length > request.maxLines || beforeBytes > request.maxBytes) {
          const removed = before.shift()
          beforeBytes -= removed._bytes
          hasEarlier = true
        }
        continue
      }

      if (request.direction === 'before') {
        hasLater = true
        break
      }
      if (after.length >= request.maxLines || afterBytes + bytes > request.maxBytes) {
        hasLater = true
        break
      }
      after.push({ ...line, _index: index, _bytes: bytes })
      afterBytes += bytes
    }
  } finally {
    reader.close()
    input.destroy()
  }

  let selected
  if (request.direction === 'before') {
    selected = before.reverse()
  } else if (request.direction === 'after') {
    selected = after
  } else {
    const beforeTarget = Math.ceil(request.maxLines / 2)
    const afterTarget = Math.floor(request.maxLines / 2)
    let selectedBefore = before.slice(-beforeTarget)
    let selectedAfter = after.slice(0, afterTarget)
    if (selectedAfter.length < afterTarget) selectedBefore = before.slice(-(request.maxLines - selectedAfter.length))
    else if (selectedBefore.length < beforeTarget) selectedAfter = after.slice(0, request.maxLines - selectedBefore.length)
    selected = [...selectedBefore, ...selectedAfter]
    let selectedBytes = selected.reduce((sum, line) => sum + line._bytes, 0)
    while (selected.length && selectedBytes > request.maxBytes) {
      const removed = selected.shift()
      selectedBytes -= removed._bytes
      hasEarlier = true
    }
    hasEarlier ||= before.length > selectedBefore.length
    hasLater ||= after.length > selectedAfter.length
  }
  const returnedBytes = selected.reduce((sum, line) => sum + line._bytes, 0)
  return {
    lines: selected.map(({ _bytes, ...line }) => line),
    returnedBytes,
    hasEarlier,
    hasLater,
  }
}

function lineMatches(line, request) {
  const lower = String(line).toLowerCase()
  // Prefer the strongest scoped identifier that is actually available. Most
  // real helper logs include runId but omit the optional attempt/step ids;
  // requiring every identifier made a successful tool call return no lines.
  const identity = request.runId || request.attemptId || request.stepId
  if (identity && !lower.includes(String(identity).toLowerCase())) return false
  if (request.query && !lower.includes(String(request.query).toLowerCase())) return false
  const timestamp = parseLineTimestamp(line)
  const startMs = request.timeRange.start ? Date.parse(request.timeRange.start) : Number.NEGATIVE_INFINITY
  const endMs = request.timeRange.end ? Date.parse(request.timeRange.end) : Number.POSITIVE_INFINITY
  return timestamp == null || (timestamp >= startMs && timestamp <= endMs)
}

function evidenceLine(rawLine, sourceId, index) {
  return {
    lineNumber: index + 1,
    level: inferLevel(rawLine),
    message: redactString(rawLine).slice(0, 16 * 1024),
    sourceId,
  }
}

function encodeCursor(sourceId, version, offset) {
  return Buffer.from(JSON.stringify({ v: 1, sourceId, version, offset }), 'utf8').toString('base64url')
}
function decodeCursor(value, sourceId, version, defaultOffset) {
  if (!value) return { offset: defaultOffset }
  try {
    const parsed = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'))
    if (parsed.v !== 1 || parsed.sourceId !== sourceId || parsed.version !== version) throw new Error('stale')
    const offset = Math.trunc(Number(parsed.offset))
    if (!Number.isSafeInteger(offset) || offset < 0) throw new Error('offset')
    return { offset }
  } catch { throw new TypeError('cursor_invalid_or_stale') }
}
function parseLineTimestamp(line) {
  const match = String(line).match(/\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})\b/)
  const parsed = match ? Date.parse(match[0]) : Number.NaN
  return Number.isFinite(parsed) ? parsed : null
}
function statusResponse(requestId, status, reason) {
  return { requestId, status, reason, nextCursor: '', previousCursor: '', hasMore: false, returnedBytes: 0 }
}
function redactString(value) { return String(value).replace(SECRET_VALUE, '[redacted]') }
function inferLevel(line) { return /error|failed|exception|错误|失败/i.test(line) ? 'error' : /warn|警告/i.test(line) ? 'warning' : 'info' }
function requireId(value, name) {
  const normalized = String(value || '').trim()
  if (!normalized || normalized.length > 128 || /[\r\n]/.test(normalized)) throw new TypeError(`${name}_invalid`)
  return normalized
}
function optionalId(value) {
  const normalized = String(value || '').trim()
  if (!normalized) return ''
  if (normalized.length > 128 || /[\r\n]/.test(normalized)) throw new TypeError('optional_id_invalid')
  return normalized
}
