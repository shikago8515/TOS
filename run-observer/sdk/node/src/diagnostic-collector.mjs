import { createHash, randomUUID } from 'node:crypto'
import { open, realpath, stat } from 'node:fs/promises'
import path from 'node:path'

const SECRET_KEY = /pass(?:word)?|pwd|token|secret|cookie|authorization|session|api[_-]?key|private[_-]?key|sign(?:ature|ed)?/i
const SECRET_VALUE = /(?:Bearer\s+[A-Za-z0-9._~+/=-]{8,}|(?:token|password|secret|api[_-]?key)\s*[=:]\s*[^\s,;]+|cookie:\s*[^\r\n]+|([?&](?:token|sign|signature|password|secret|key)=)[^&#\s]+)/ig

export async function collectDiagnosticBundle(options) {
  const runId = requireId(options.runId, 'runId')
  const attemptId = requireId(options.attemptId, 'attemptId')
  const moduleId = requireId(options.moduleId, 'moduleId')
  const instanceId = requireId(options.instanceId, 'instanceId')
  const roots = []
  for (const root of (options.allowedRoots || []).slice(0, 16)) {
    try {
      const resolved = await realpath(path.resolve(root))
      if ((await stat(resolved)).isDirectory()) roots.push(resolved)
    } catch {
      // Missing optional log roots are normal on a fresh installation.
    }
  }
  const candidates = Array.isArray(options.logFiles) ? options.logFiles : []
  const maxLines = Math.min(300, Math.max(1, Number(options.maxLines || 300)))
  const maxBytesPerFile = Math.min(1024 * 1024, Math.max(4096, Number(options.maxBytesPerFile || 256 * 1024)))
  const logs = []
  let truncated = candidates.length > 128
  const resolvedCandidates = []

  for (const [candidateIndex, candidate] of candidates.slice(0, 128).entries()) {
    const resolved = await safeAllowedPath(candidate, roots)
    if (!resolved) continue
    const info = await stat(resolved)
    resolvedCandidates.push({ resolved, modifiedAtMs: Number(info.mtimeMs) || 0, candidateIndex })
  }

  // Read older files first and keep a bounded rolling tail. This makes the
  // retained diagnostic lines deterministic and ensures the most recent
  // run/attempt matches win even when an earlier log file is very noisy.
  resolvedCandidates.sort((left, right) => (
    left.modifiedAtMs - right.modifiedAtMs
    || left.candidateIndex - right.candidateIndex
    || left.resolved.localeCompare(right.resolved)
  ))
  for (const candidate of resolvedCandidates) {
    const tail = await readTail(candidate.resolved, maxBytesPerFile)
    truncated ||= tail.truncated
    for (const line of tail.text.split(/\r?\n/)) {
      if (!line || (!line.includes(runId) && !line.includes(attemptId))) continue
      logs.push({ occurredAt: null, level: inferLevel(line), message: redactString(line).slice(0, 4096), stepId: '' })
      if (logs.length > maxLines) {
        logs.splice(0, logs.length - maxLines)
        truncated = true
      }
    }
  }

  const steps = sanitizeSteps(options.steps || [])
  const artifacts = await sanitizeArtifacts(options.artifacts || [], roots)
  return enforceBundleBudget({
    schemaVersion: '1.0',
    bundleId: randomUUID(),
    source: {
      system: String(options.sourceSystem || 'unknown'),
      instanceId,
      environment: String(options.environment || 'local'),
      version: String(options.sourceVersion || ''),
    },
    run: {
      runId,
      moduleId,
      attemptId,
      batchId: String(options.batchId || ''),
      parentRunId: '',
      trigger: String(options.trigger || 'manual'),
    },
    capturedAt: new Date().toISOString(),
    trigger: ['failed', 'partial', 'interrupted', 'manual'].includes(options.trigger) ? options.trigger : 'manual',
    helperVersion: String(options.helperVersion || ''),
    steps,
    logs,
    artifacts,
    error: redactValue(options.error || {}),
    context: redactValue(options.context || {}),
    truncated,
  }, options.maxBundleBytes)
}

function enforceBundleBudget(bundle, requestedMaxBytes) {
  const maxBytes = Math.min(256 * 1024, Math.max(32 * 1024, Number(requestedMaxBytes || 240 * 1024)))
  const byteLength = () => Buffer.byteLength(JSON.stringify(bundle), 'utf8')
  if (byteLength() <= maxBytes) return bundle

  bundle.truncated = true
  bundle.error = compactEvidence(bundle.error)
  bundle.context = compactContext(bundle.context)
  for (const field of ['logs', 'steps', 'artifacts']) {
    while (byteLength() > maxBytes && bundle[field].length > 0) {
      const removeCount = Math.max(1, Math.ceil(bundle[field].length / 10))
      if (field === 'artifacts') bundle[field].splice(-removeCount, removeCount)
      else bundle[field].splice(0, removeCount)
    }
  }
  if (byteLength() > maxBytes) bundle.context = {}
  if (byteLength() > maxBytes) bundle.error = {}
  return bundle
}

function compactEvidence(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { message: redactString(String(value || '')).slice(0, 2000) }
  }
  const result = {}
  for (const key of ['errorCode', 'errorType', 'stepId', 'message', 'error', 'stack']) {
    if (value[key] == null) continue
    result[key] = redactString(String(value[key])).slice(0, key === 'stack' ? 4096 : 2000)
  }
  return result
}

function compactContext(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  return Object.fromEntries(['status', 'moduleId', 'automationId']
    .filter((key) => value[key] != null)
    .map((key) => [key, redactString(String(value[key])).slice(0, 256)]))
}

async function safeAllowedPath(candidate, roots) {
  try {
    const resolved = await realpath(path.resolve(String(candidate || '')))
    const allowed = roots.some((root) => resolved === root || resolved.startsWith(`${root}${path.sep}`))
    if (!allowed || !(await stat(resolved)).isFile()) return null
    return resolved
  } catch { return null }
}

async function readTail(file, maxBytes) {
  const info = await stat(file)
  const length = Math.min(info.size, maxBytes)
  const handle = await open(file, 'r')
  try {
    const buffer = Buffer.alloc(length)
    await handle.read(buffer, 0, length, Math.max(0, info.size - length))
    return { text: buffer.toString('utf8'), truncated: info.size > length }
  } finally { await handle.close() }
}

function sanitizeSteps(value) {
  if (!Array.isArray(value)) return []
  return value.slice(-200).map((step) => ({
    stepId: String(step?.stepId || '').slice(0, 128),
    name: redactString(String(step?.name || step?.stepName || 'step')).slice(0, 256),
    status: ['pending', 'running', 'success', 'partial', 'failed', 'skipped'].includes(step?.status) ? step.status : 'pending',
    startedAt: step?.startedAt || null,
    finishedAt: step?.finishedAt || null,
    message: redactString(String(step?.message || '')).slice(0, 2000),
  }))
}

async function sanitizeArtifacts(value, roots) {
  if (!Array.isArray(value)) return []
  const result = []
  for (const item of value.slice(0, 100)) {
    const name = path.basename(String(item?.name || item?.path || 'artifact'))
    let size = Math.max(0, Number(item?.size || 0))
    let sha256 = /^[a-f0-9]{64}$/i.test(String(item?.sha256 || '')) ? String(item.sha256) : ''
    if (item?.path) {
      const resolved = await safeAllowedPath(item.path, roots)
      if (resolved) {
        const info = await stat(resolved)
        size = info.size
        if (info.size <= 16 * 1024 * 1024) sha256 = await hashFile(resolved)
      }
    }
    result.push({ fileId: String(item?.fileId || ''), name, size, sha256, role: String(item?.role || 'diagnostic').slice(0, 32) })
  }
  return result
}

async function hashFile(file) {
  const handle = await open(file, 'r')
  const hash = createHash('sha256')
  try {
    for await (const chunk of handle.readableWebStream()) hash.update(Buffer.from(chunk))
    return hash.digest('hex')
  } finally { await handle.close() }
}

function redactValue(value, depth = 0) {
  if (depth > 8) return '[max-depth]'
  if (value == null || ['boolean', 'number'].includes(typeof value)) return value
  if (typeof value === 'string') return redactString(value).slice(0, 4096)
  if (Array.isArray(value)) return value.slice(0, 500).map((item) => redactValue(item, depth + 1))
  if (typeof value === 'object') return Object.fromEntries(Object.entries(value).slice(0, 200).map(([key, item]) => [key.slice(0, 128), SECRET_KEY.test(key) ? '[redacted]' : redactValue(item, depth + 1)]))
  return String(value)
}

function redactString(value) { return value.replace(SECRET_VALUE, '[redacted]') }
function inferLevel(line) { return /error|failed|exception|错误|失败/i.test(line) ? 'error' : /warn|警告/i.test(line) ? 'warning' : 'info' }
function requireId(value, name) {
  const normalized = String(value || '').trim()
  if (!normalized || normalized.length > 128 || /[\r\n]/.test(normalized)) throw new TypeError(`${name} is invalid`)
  return normalized
}
