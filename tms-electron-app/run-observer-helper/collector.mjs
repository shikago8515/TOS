import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import { createInterface } from 'node:readline'

import { FULL_LOG_ATTACHMENT_CAPABILITY, publicSourceRegistry } from './registry.mjs'

const FORBIDDEN_REQUEST_KEY = /path|file|sql|url|uri|dsn|command|shell|bucket|object.?key|signed/i
const SECRET_VALUE = /(?:Bearer\s+[A-Za-z0-9._~+/=-]{8,}|(?:token|password|secret|api[_-]?key|cookie|authorization)\s*[=:]\s*[^\s,;]+|([?&](?:token|sign|signature|password|secret|key)=)[^&#\s]+)/ig
const ALLOWED_DIRECTIONS = new Set(['before', 'after', 'both'])
const MAX_LINES_PER_PAGE = 5000
const MAX_BYTES_PER_PAGE = 2 * 1024 * 1024
const MAX_LOG_ATTACHMENT_BYTES = 20 * 1024 * 1024
const MAX_LOG_ATTACHMENT_WIRE_BYTES = 20 * 1024 * 1024
const MAX_ATTACHMENT_MODEL_BYTES = 256 * 1024
const MAX_ATTACHMENT_MODEL_LINES = 500
const WINDOWS_FORBIDDEN_FILENAME_CHARACTER = /[<>:"/\\|?*]/
const CONTROL_FILENAME_CHARACTER = /[\u0000-\u001f\u007f]/

export async function collectEvidencePage(request, options) {
  const normalized = validateEvidenceRequest(request, options.instanceId)
  const availableSources = options.sources || []
  const exactSources = availableSources.filter(
    (candidate) => candidate.sourceId === normalized.component,
  )
  const componentSources = exactSources.length
    ? []
    : availableSources.filter((candidate) => candidate.component === normalized.component)
  const matches = exactSources.length ? exactSources : componentSources
  if (matches.length > 1) {
    return statusResponse(
      normalized.requestId,
      normalized.leaseId,
      'denied',
      'component_ambiguous',
    )
  }
  const source = matches[0]
  if (!source) return statusResponse(normalized.requestId, normalized.leaseId, 'unavailable', 'component_not_registered')
  if (!bindingScopeIsActive(source, options.getDeviceContext)) {
    return statusResponse(normalized.requestId, normalized.leaseId, 'denied', 'binding_session_inactive')
  }
  const sourceAccess = await inspectAllowedSource(source, options.allowedRoots || [])
  if (!sourceAccess.allowed) {
    return statusResponse(normalized.requestId, normalized.leaseId, 'denied', 'source_not_allowed')
  }
  if (!sourceAccess.fileExists) {
    return sourceStatusResponse(
      normalized,
      source,
      'unavailable',
      'source_file_missing',
      sourceAccess.availability,
    )
  }
  const resolved = sourceAccess.resolved
  const attachmentFilename = normalized.attachment
    ? trustedLogAttachmentFilename(source, resolved, sourceAccess.ordinaryFile)
    : ''
  if (normalized.attachment && !attachmentFilename) {
    return statusResponse(normalized.requestId, normalized.leaseId, 'denied', 'attachment_source_not_allowed')
  }

  const sourceInfo = sourceAccess.sourceInfo
  const bindingScan = resolveBindingScan(source, sourceInfo)
  if (bindingScan.reason) {
    return sourceStatusResponse(
      normalized,
      source,
      'unavailable',
      bindingScan.reason,
      { ...sourceAccess.availability, emptyReason: bindingScan.reason },
    )
  }
  const sourceVersion = createHash('sha256')
    // Appends must not invalidate an active investigation cursor. Rotation
    // changes the file identity/birth time and is rejected as a stale cursor.
    .update(`${resolved}\0${sourceInfo.dev}\0${sourceInfo.ino}\0${sourceInfo.birthtimeMs}\0${bindingScan.startOffset}`)
    .digest('hex')
    .slice(0, 24)
  const defaultOffset = normalized.direction === 'after' ? 0 : Number.MAX_SAFE_INTEGER
  const cursor = decodeCursor(normalized.cursor, source.sourceId, sourceVersion, defaultOffset)
  const scan = await scanEvidenceWindow(
    resolved,
    source.sourceId,
    normalized,
    cursor.offset,
    {
      bindingIssuedAt: source.bindingId ? (source.bindingIssuedAt || 'invalid-binding-time') : '',
      requireTimestamp: Boolean(source.bindingId && !bindingScan.boundaryActive),
      startOffset: bindingScan.startOffset,
    },
  )
  // Binding can be revoked or replaced while a large file is being scanned.
  // Fail closed instead of returning a page collected across that boundary.
  if (!bindingScopeIsActive(source, options.getDeviceContext)) {
    return statusResponse(normalized.requestId, normalized.leaseId, 'denied', 'binding_session_changed')
  }
  const selected = scan.lines
  const attachment = normalized.attachment
    ? await collectLogAttachment(
        resolved,
        attachmentFilename,
        normalized,
      )
    : null
  const returnedBytes = scan.returnedBytes + (attachment?.sizeBytes || 0)

  // A second scan can take long enough for the account to be unbound or
  // replaced. Never return an attachment collected across that boundary.
  if (!bindingScopeIsActive(source, options.getDeviceContext)) {
    return statusResponse(normalized.requestId, normalized.leaseId, 'denied', 'binding_session_changed')
  }

  if (!selected.length && !attachment) {
    const emptyReason = sourceInfo.size === 0 ? 'source_file_empty' : 'no_matching_evidence'
    return sourceStatusResponse(
      normalized,
      source,
      'unavailable',
      emptyReason,
      { ...sourceAccess.availability, emptyReason },
    )
  }

  const selectedIndexes = selected.map((line) => line._index)
  const minimumSelected = selectedIndexes.length ? Math.min(...selectedIndexes) : cursor.offset
  const maximumSelected = selectedIndexes.length ? Math.max(...selectedIndexes) : cursor.offset - 1
  const previousCursor = !selectedIndexes.length || !scan.hasEarlier || minimumSelected <= 0
    ? '' : encodeCursor(source.sourceId, sourceVersion, minimumSelected)
  const nextCursor = !selectedIndexes.length || !scan.hasLater
    ? '' : encodeCursor(source.sourceId, sourceVersion, maximumSelected + 1)

  return {
    requestId: normalized.requestId,
    leaseId: normalized.leaseId,
    status: 'fulfilled',
    // The attachment is already a complete newest-first bounded snapshot;
    // cursors only describe the small model evidence page and must not imply
    // that another file fragment is required for the download.
    nextCursor: attachment ? '' : nextCursor,
    previousCursor: attachment ? '' : previousCursor,
    hasMore: attachment ? false : (scan.hasEarlier || scan.hasLater),
    returnedBytes,
    evidence: {
      source: publicSourceRegistry([source])[0],
      lines: selected.map(({ _index, ...line }) => line),
      refs: [],
      sourceTruncated: false,
      sourceAvailability: sourceAccess.availability,
      ...(attachment ? { attachment } : {}),
    },
  }
}

export function validateEvidenceRequest(request, expectedInstanceId) {
  if (!request || typeof request !== 'object' || Array.isArray(request)) throw new TypeError('request_invalid')
  for (const key of Object.keys(request)) {
    if (FORBIDDEN_REQUEST_KEY.test(key)) throw new TypeError(`request_field_denied:${key}`)
  }
  const allowedKeys = new Set([
    'requestId', 'leaseId', 'instanceId', 'runId', 'attemptId', 'stepId', 'component', 'timeRange',
    'before', 'after', 'cursor', 'direction', 'maxLines', 'maxBytes', 'query', 'levels', 'attachment',
  ])
  const unknown = Object.keys(request).find((key) => !allowedKeys.has(key))
  if (unknown) throw new TypeError(`request_field_unknown:${unknown}`)
  const requestId = requireId(request.requestId, 'requestId')
  const instanceId = requireId(request.instanceId, 'instanceId')
  if (instanceId !== expectedInstanceId) throw new TypeError('instance_mismatch')
  const direction = String(request.direction || 'both')
  if (!ALLOWED_DIRECTIONS.has(direction)) throw new TypeError('direction_invalid')
  const attachment = normalizeAttachment(request.attachment)
  const maxLines = Math.min(MAX_LINES_PER_PAGE, Math.max(1, Math.trunc(Number(request.maxLines) || 500)))
  const maxBytes = Math.min(MAX_BYTES_PER_PAGE, Math.max(4096, Math.trunc(Number(request.maxBytes) || 256 * 1024)))
  return {
    requestId,
    leaseId: requireLeaseId(request.leaseId),
    instanceId,
    runId: optionalId(request.runId),
    attemptId: optionalId(request.attemptId),
    stepId: optionalId(request.stepId),
    component: requireId(request.component, 'component'),
    timeRange: normalizeTimeRange(request.timeRange, request.after, request.before),
    cursor: String(request.cursor || '').slice(0, 1024),
    direction,
    maxLines: attachment ? Math.min(maxLines, MAX_ATTACHMENT_MODEL_LINES) : maxLines,
    maxBytes: attachment ? Math.min(maxBytes, MAX_ATTACHMENT_MODEL_BYTES) : maxBytes,
    query: String(request.query || '').slice(0, 512),
    levels: normalizeLevels(request.levels),
    attachment,
  }
}

function normalizeAttachment(value) {
  if (value == null) return null
  if (typeof value !== 'object' || Array.isArray(value)) throw new TypeError('attachment_invalid')
  const keys = Object.keys(value)
  if (keys.some((key) => FORBIDDEN_REQUEST_KEY.test(key))) throw new TypeError('attachment_field_denied')
  const unknown = keys.find((key) => !['format', 'maxBytes'].includes(key))
  if (unknown) throw new TypeError(`attachment_field_unknown:${unknown}`)
  if (value.format !== 'text') throw new TypeError('attachment_format_invalid')
  const maxBytes = Math.trunc(Number(value.maxBytes))
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 4096 || maxBytes > MAX_LOG_ATTACHMENT_BYTES) {
    throw new TypeError('attachment_maxBytes_invalid')
  }
  return { format: 'text', maxBytes }
}

function normalizeLevels(value) {
  if (value == null) return []
  if (!Array.isArray(value) || value.length > 3) throw new TypeError('levels_invalid')
  const levels = [...new Set(value.map((item) => String(item || '').trim().toLowerCase()))]
  if (levels.some((item) => !['info', 'warning', 'error'].includes(item))) {
    throw new TypeError('levels_invalid')
  }
  return levels
}

function requireLeaseId(value) {
  if (typeof value !== 'string' || value !== value.trim()
      || !value || value.length > 64 || /[\r\n]/.test(value)) throw new TypeError('leaseId_invalid')
  return value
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

async function inspectAllowedSource(source, allowedRoots) {
  const candidate = path.resolve(String(source?.localPath || ''))
  if (!candidate || candidate === path.parse(candidate).root) return { allowed: false }
  const configuredRoots = (Array.isArray(allowedRoots) ? allowedRoots : [])
    .slice(0, 64)
    .map((root) => path.resolve(String(root || '')))
    .filter((root) => root && root !== path.parse(root).root)
  const lexicalRoots = configuredRoots.filter((root) => isPathAtOrInside(candidate, root))
  if (!lexicalRoots.length) return { allowed: false }

  let resolved
  let sourceInfo
  let candidateInfo
  try {
    candidateInfo = await lstat(candidate)
    resolved = await realpath(candidate)
    sourceInfo = await stat(resolved)
  } catch (error) {
    if (error?.code !== 'ENOENT') return { allowed: false }
    return {
      allowed: true,
      fileExists: false,
      resolved: '',
      availability: sourceAvailability(false, false, 'source_file_missing', ''),
    }
  }
  if (!sourceInfo.isFile()) return { allowed: false }

  let realpathAllowed = false
  for (const root of lexicalRoots) {
    try {
      const resolvedRoot = await realpath(root)
      if (isPathAtOrInside(resolved, resolvedRoot)) {
        realpathAllowed = true
        break
      }
    } catch {
      // Missing optional exact paths are handled above; an existing source
      // must never inherit trust from a root that cannot itself be resolved.
    }
  }
  if (!realpathAllowed) return { allowed: false }
  return {
    allowed: true,
    fileExists: true,
    resolved,
    sourceInfo,
    // Dynamic discovery only registers Dirent.isFile() entries. Recheck at
    // read time so a symlink cannot turn a fixed-directory attachment source
    // into an arbitrary target outside that directory.
    ordinaryFile: candidateInfo.isFile(),
    availability: sourceAvailability(true, true, '', sourceInfo.mtime.toISOString()),
  }
}

async function scanEvidenceWindow(file, sourceId, request, cursorOffset, bindingScope = {}) {
  const before = []
  const after = []
  let beforeBytes = 0
  let afterBytes = 0
  let hasEarlier = false
  let hasLater = false
  let lineIndex = 0
  const input = createReadStream(file, {
    encoding: 'utf8',
    start: Math.max(0, Math.trunc(Number(bindingScope.startOffset) || 0)),
  })
  const reader = createInterface({ input, crlfDelay: Infinity })
  try {
    for await (const rawLine of reader) {
      const index = lineIndex++
      // A shared physical diagnostics file may contain an older account's
      // history. Binding-scoped reads therefore fail closed for malformed
      // lines without a timestamp instead of treating them as in-range.
      if (!lineMatches(rawLine, request, bindingScope)) continue
      const level = inferLevel(rawLine)
      if (request.levels.length && !request.levels.includes(level)) continue
      const line = evidenceLine(rawLine, sourceId, index, level)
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
  const returnedBytes = selected.reduce(
    (sum, line) => sum + Buffer.byteLength(line.message, 'utf8'),
    0,
  )
  return {
    lines: selected.map(({ _bytes, ...line }) => line),
    returnedBytes,
    hasEarlier,
    hasLater,
  }
}

async function collectLogAttachment(file, filename, request) {
  if (!isSafeLogAttachmentFilename(filename)) throw new TypeError('attachment_source_not_allowed')
  const maxBytes = request.attachment.maxBytes
  const retained = []
  let retainedHead = 0
  let retainedBytes = 0
  let retainedWireBytes = 0
  let truncated = false
  const input = createReadStream(file, {
    encoding: 'utf8',
    start: 0,
  })
  const reader = createInterface({ input, crlfDelay: Infinity })
  try {
    for await (const rawLine of reader) {
      // A full-file attachment is an explicit, audited administrator export.
      // Keep the model preview binding/time scoped, but include the existing
      // contents of this locally registered fixed-directory log file so a
      // newly paired Helper can actually deliver the diagnostic file.
      let line = redactString(rawLine)
      let bytes = Buffer.byteLength(line, 'utf8') + 1
      let wireBytes = logAttachmentWireBytes(line)
      if (bytes > maxBytes || wireBytes > MAX_LOG_ATTACHMENT_WIRE_BYTES) {
        line = truncateLogAttachmentLine(line, maxBytes, MAX_LOG_ATTACHMENT_WIRE_BYTES)
        bytes = Buffer.byteLength(line, 'utf8') + 1
        wireBytes = logAttachmentWireBytes(line)
        retained.length = 0
        retainedHead = 0
        retainedBytes = 0
        retainedWireBytes = 0
        truncated = true
      }
      retained.push({ line, bytes, wireBytes })
      retainedBytes += bytes
      retainedWireBytes += wireBytes
      while (retainedHead < retained.length
          && (retainedBytes > maxBytes || retainedWireBytes > MAX_LOG_ATTACHMENT_WIRE_BYTES)) {
        retainedBytes -= retained[retainedHead].bytes
        retainedWireBytes -= retained[retainedHead].wireBytes
        retainedHead += 1
        truncated = true
      }
      if (retainedHead > 4096 && retainedHead * 2 > retained.length) {
        retained.splice(0, retainedHead)
        retainedHead = 0
      }
    }
  } finally {
    reader.close()
    input.destroy()
  }
  const selected = retained.slice(retainedHead)
  // 空日志仍是一个真实、已授权的本机文件。返回合法的 0 字节附件，避免
  // 上层把“文件存在但为空”误判成 no_matching_evidence。
  const content = selected.length ? `${selected.map((item) => item.line).join('\n')}\n` : ''
  const sizeBytes = Buffer.byteLength(content, 'utf8')
  const wireBytes = Buffer.byteLength(JSON.stringify(content), 'utf8') - 2
  if (sizeBytes > maxBytes || sizeBytes > MAX_LOG_ATTACHMENT_BYTES) {
    throw new RangeError('attachment_too_large')
  }
  if (wireBytes > MAX_LOG_ATTACHMENT_WIRE_BYTES) throw new RangeError('attachment_wire_too_large')
  return {
    filename,
    content,
    contentType: 'text/plain; charset=utf-8',
    lineCount: selected.length,
    sizeBytes,
    sha256: createHash('sha256').update(content, 'utf8').digest('hex'),
    truncated,
    redacted: true,
  }
}

function trustedLogAttachmentFilename(source, resolvedPath, ordinaryFile) {
  const capabilities = Array.isArray(source?.capabilities) ? source.capabilities : []
  if (!capabilities.includes(FULL_LOG_ATTACHMENT_CAPABILITY)
      || String(source?.kind || '') !== 'text'
      || !ordinaryFile) return ''
  // Use the registered direct-child basename. realpath is only the verified
  // read target and may normalize case/Unicode differently on some volumes.
  const filename = path.basename(String(source?.localPath || resolvedPath || ''))
  if (isSafeLogAttachmentFilename(filename)) return filename
  // 极端旧文件名不满足跨平台 basename 约束时仍使用不可逆名称，避免把
  // 路径控制字符带过 Helper 边界；Windows 日志的正常原始名称会原样保留。
  const digest = createHash('sha256').update(filename, 'utf8').digest('hex')
  return `tos-log-${digest}.log`
}

function isSafeLogAttachmentFilename(value) {
  const filename = String(value || '')
  return Boolean(
    filename
    && filename === filename.trim()
    && [...filename].length <= 160
    && filename !== '.'
    && filename !== '..'
    && !filename.endsWith('.')
    && !filename.endsWith(' ')
    && !CONTROL_FILENAME_CHARACTER.test(filename)
    && !WINDOWS_FORBIDDEN_FILENAME_CHARACTER.test(filename)
    && /\.log$/i.test(filename)
  )
}

function truncateLogAttachmentLine(value, maxBytes, maxWireBytes) {
  const text = String(value)
  const fits = (candidate) => (
    Buffer.byteLength(candidate, 'utf8') + 1 <= maxBytes
    && logAttachmentWireBytes(candidate) <= maxWireBytes
  )
  if (fits(text)) return text
  let low = 0
  let high = text.length
  while (low < high) {
    const middle = Math.ceil((low + high) / 2)
    if (fits(text.slice(0, middle))) low = middle
    else high = middle - 1
  }
  return text.slice(0, low)
}

function logAttachmentWireBytes(line) {
  return Buffer.byteLength(JSON.stringify(`${line}\n`), 'utf8') - 2
}

function lineMatches(line, request, bindingScope = {}) {
  const lower = String(line).toLowerCase()
  // Prefer the strongest scoped identifier that is actually available. Most
  // real helper logs include runId but omit the optional attempt/step ids;
  // requiring every identifier made a successful tool call return no lines.
  const identity = request.runId || request.attemptId || request.stepId
  if (identity && !lower.includes(String(identity).toLowerCase())) return false
  if (request.query && !lower.includes(String(request.query).toLowerCase())) return false
  const timestamp = parseLineTimestamp(line)
  if (bindingScope.requireTimestamp && timestamp == null) return false
  if (timestamp == null) return true
  const requestedStartMs = request.timeRange.start
    ? Date.parse(request.timeRange.start)
    : Number.NEGATIVE_INFINITY
  const bindingStartMs = bindingScope.bindingIssuedAt
    ? Date.parse(bindingScope.bindingIssuedAt)
    : Number.NEGATIVE_INFINITY
  const startMs = Math.max(requestedStartMs, bindingStartMs)
  const endMs = request.timeRange.end ? Date.parse(request.timeRange.end) : Number.POSITIVE_INFINITY
  return timestamp == null || (timestamp >= startMs && timestamp <= endMs)
}

function evidenceLine(rawLine, sourceId, index, level = inferLevel(rawLine)) {
  return {
    lineNumber: index + 1,
    level,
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
function statusResponse(requestId, leaseId, status, reason) {
  return { requestId, leaseId, status, reason, nextCursor: '', previousCursor: '', hasMore: false, returnedBytes: 0 }
}
function sourceStatusResponse(request, source, status, reason, availability) {
  return {
    ...statusResponse(request.requestId, request.leaseId, status, reason),
    evidence: {
      source: publicSourceRegistry([source])[0],
      lines: [],
      refs: [],
      sourceTruncated: false,
      sourceAvailability: availability,
    },
  }
}
function sourceAvailability(available, fileExists, emptyReason, lastModifiedAt) {
  return {
    available: Boolean(available),
    fileExists: Boolean(fileExists),
    emptyReason: String(emptyReason || ''),
    lastModifiedAt: String(lastModifiedAt || ''),
  }
}
function resolveBindingScan(source, sourceInfo) {
  if (!source?.bindingId) return { boundaryActive: false, startOffset: 0, reason: '' }
  const boundary = source.bindingBoundary
  if (!validBindingBoundary(boundary)) {
    return { boundaryActive: false, startOffset: 0, reason: '' }
  }
  const capturedAtMs = Date.parse(boundary.capturedAt)
  if (!boundary.existed) {
    return sourceCreatedAfterBoundary(sourceInfo, capturedAtMs)
      ? { boundaryActive: true, startOffset: 0, reason: '' }
      : { boundaryActive: true, startOffset: 0, reason: 'source_binding_boundary_changed' }
  }
  const sameIdentity = String(sourceInfo.dev) === boundary.dev
    && String(sourceInfo.ino) === boundary.ino
    && Math.abs(Number(sourceInfo.birthtimeMs) - boundary.birthtimeMs) < 1
  if (sameIdentity) {
    return {
      boundaryActive: true,
      // Truncation removes pre-binding bytes, so the new file contents can be
      // read from zero without exposing the old binding history.
      startOffset: sourceInfo.size >= boundary.startOffset ? boundary.startOffset : 0,
      reason: '',
    }
  }
  return sourceCreatedAfterBoundary(sourceInfo, capturedAtMs)
    ? { boundaryActive: true, startOffset: 0, reason: '' }
    : { boundaryActive: true, startOffset: 0, reason: 'source_binding_boundary_changed' }
}
function validBindingBoundary(value) {
  return value && typeof value === 'object' && !Array.isArray(value)
    && Number.isFinite(Date.parse(value.capturedAt))
    && typeof value.existed === 'boolean'
    && Number.isSafeInteger(value.startOffset) && value.startOffset >= 0
    && typeof value.dev === 'string' && typeof value.ino === 'string'
    && Number.isFinite(value.birthtimeMs) && value.birthtimeMs >= 0
}
function sourceCreatedAfterBoundary(sourceInfo, capturedAtMs) {
  const createdAtMs = Number(sourceInfo.birthtimeMs) > 0
    ? Number(sourceInfo.birthtimeMs)
    : Math.max(Number(sourceInfo.ctimeMs) || 0, Number(sourceInfo.mtimeMs) || 0)
  // Filesystem timestamps can have coarse (one-second) precision.
  return createdAtMs + 1000 >= capturedAtMs
}
function isPathAtOrInside(candidate, root) {
  const relative = path.relative(path.resolve(root), path.resolve(candidate))
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))
}
function bindingScopeIsActive(source, getDeviceContext) {
  if (!source?.bindingId) return true
  if (typeof getDeviceContext !== 'function') return false
  try {
    const activeBindingId = String(getDeviceContext()?.bindingId || '').trim().toLowerCase()
    return Boolean(activeBindingId && activeBindingId === String(source.bindingId).trim().toLowerCase())
  } catch { return false }
}
function redactString(value) { return String(value).replace(SECRET_VALUE, '[redacted]') }
function inferLevel(line) { return /error|fail(?:ed|ure)?|exception|错误|失败/i.test(line) ? 'error' : /warn|警告/i.test(line) ? 'warning' : 'info' }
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
