const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')

const DESCRIPTOR_VERSION = 1

function attachBindingLogBoundaries(options = {}) {
  const sourceContext = options.sourceContext || {}
  const bindingSession = options.bindingSession
  if (!bindingSession?.storageKey) {
    return { ...sourceContext, sourceBoundaries: new Map() }
  }
  const runObserverDir = requireDirectory(options.runObserverDir)
  const descriptorPath = path.join(
    runObserverDir,
    'binding-sessions',
    `${bindingSession.storageKey}.sources.json`,
  )
  const descriptor = readDescriptor(descriptorPath)
  let changed = !descriptor
  const current = descriptor || { version: DESCRIPTOR_VERSION, sources: {} }
  const candidatePaths = uniquePaths([
    ...(sourceContext.candidateSourcePaths || []),
    ...(sourceContext.allowedSourcePaths || []),
  ])
  for (const sourcePath of candidatePaths) {
    const sourceKey = boundaryKeyForPath(sourcePath)
    if (current.sources[sourceKey]) continue
    current.sources[sourceKey] = captureBoundary(sourcePath, options.now?.() || new Date())
    changed = true
  }
  if (changed) writeDescriptor(descriptorPath, current)

  const sourceBoundaries = new Map()
  for (const sourcePath of sourceContext.allowedSourcePaths || []) {
    const boundary = current.sources[boundaryKeyForPath(sourcePath)]
    if (boundary) sourceBoundaries.set(normalizePathKey(sourcePath), boundary)
  }
  return { ...sourceContext, sourceBoundaries }
}

function captureBoundary(sourcePath, capturedAt) {
  const capturedAtDate = capturedAt instanceof Date ? capturedAt : new Date(capturedAt)
  const capturedAtIso = Number.isFinite(capturedAtDate.getTime())
    ? capturedAtDate.toISOString()
    : new Date().toISOString()
  try {
    const info = fs.statSync(sourcePath)
    if (!info.isFile()) throw new Error('not_file')
    return {
      capturedAt: capturedAtIso,
      existed: true,
      startOffset: Math.max(0, Math.trunc(info.size)),
      dev: String(info.dev),
      ino: String(info.ino),
      birthtimeMs: finiteNumber(info.birthtimeMs),
    }
  } catch (_error) {
    return {
      capturedAt: capturedAtIso,
      existed: false,
      startOffset: 0,
      dev: '',
      ino: '',
      birthtimeMs: 0,
    }
  }
}

function readDescriptor(descriptorPath) {
  try {
    const parsed = JSON.parse(fs.readFileSync(descriptorPath, 'utf8'))
    if (parsed?.version !== DESCRIPTOR_VERSION
        || !parsed.sources || typeof parsed.sources !== 'object' || Array.isArray(parsed.sources)) {
      return null
    }
    const sources = {}
    for (const [key, value] of Object.entries(parsed.sources)) {
      if (!/^[a-f0-9]{64}$/.test(key) || !validBoundary(value)) continue
      sources[key] = value
    }
    return { version: DESCRIPTOR_VERSION, sources }
  } catch (_error) {
    return null
  }
}

function validBoundary(value) {
  return value && typeof value === 'object' && !Array.isArray(value)
    && typeof value.capturedAt === 'string' && Number.isFinite(Date.parse(value.capturedAt))
    && typeof value.existed === 'boolean'
    && Number.isSafeInteger(value.startOffset) && value.startOffset >= 0
    && typeof value.dev === 'string' && value.dev.length <= 64
    && typeof value.ino === 'string' && value.ino.length <= 64
    && Number.isFinite(value.birthtimeMs) && value.birthtimeMs >= 0
}

function writeDescriptor(descriptorPath, descriptor) {
  fs.mkdirSync(path.dirname(descriptorPath), { recursive: true })
  const temporaryPath = `${descriptorPath}.${process.pid}.${crypto.randomUUID()}.tmp`
  try {
    fs.writeFileSync(temporaryPath, JSON.stringify(descriptor), {
      encoding: 'utf8', flag: 'wx', mode: 0o600,
    })
    fs.renameSync(temporaryPath, descriptorPath)
  } finally {
    try { fs.unlinkSync(temporaryPath) } catch (_error) { /* already renamed */ }
  }
}

function boundaryKeyForPath(value) {
  return crypto.createHash('sha256').update(normalizePathKey(value)).digest('hex')
}

function normalizePathKey(value) {
  const resolved = path.resolve(String(value || ''))
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

function uniquePaths(values) {
  const output = []
  const seen = new Set()
  for (const value of values || []) {
    const normalized = normalizePathKey(value)
    if (!normalized || normalized === path.parse(normalized).root || seen.has(normalized)) continue
    seen.add(normalized)
    output.push(path.resolve(String(value)))
  }
  return output
}

function requireDirectory(value) {
  const resolved = path.resolve(String(value || ''))
  if (!resolved || resolved === path.parse(resolved).root) {
    throw new TypeError('binding boundary directory is invalid')
  }
  return resolved
}

function finiteNumber(value) {
  const normalized = Number(value)
  return Number.isFinite(normalized) && normalized >= 0 ? normalized : 0
}

module.exports = {
  attachBindingLogBoundaries,
  boundaryKeyForPath,
  normalizePathKey,
}
