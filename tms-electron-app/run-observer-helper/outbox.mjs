import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

export function createEvidenceOutbox(options) {
  const directory = path.resolve(options.directory)
  const maxEntryBytes = options.maxEntryBytes || 2304 * 1024
  const maxFiles = options.maxFiles || 64
  const maxTotalBytes = options.maxTotalBytes || 64 * 1024 * 1024

  return { acknowledge, list, put }

  function put(response) {
    const requestId = requireId(response?.requestId)
    const leaseId = requireLeaseId(response?.leaseId)
    const responseId = createHash('sha256').update(`${requestId}\0${leaseId}`).digest('hex')
    fs.mkdirSync(directory, { recursive: true })
    const targetPath = path.join(directory, `${responseId}.json`)
    if (fs.existsSync(targetPath)) return responseId
    const temporaryPath = path.join(directory, `.${responseId}.${process.pid}.tmp`)
    const content = JSON.stringify({ responseId, response })
    if (Buffer.byteLength(content, 'utf8') > maxEntryBytes) throw new RangeError('evidence_response_too_large')
    try {
      fs.writeFileSync(temporaryPath, content, { encoding: 'utf8', flag: 'wx' })
      fs.renameSync(temporaryPath, targetPath)
    } finally {
      try { fs.unlinkSync(temporaryPath) } catch { /* already renamed */ }
    }
    prune()
    return responseId
  }

  function list(limit = 10) {
    try {
      return entries()
        .filter((entry) => entry.size <= maxEntryBytes)
        .slice(0, Math.min(20, Math.max(1, Number(limit) || 10)))
        .map((entry) => {
          try {
            const envelope = JSON.parse(fs.readFileSync(entry.filePath, 'utf8'))
            if (`${envelope.responseId}.json` === entry.name) return envelope
          } catch { /* terminal local corruption */ }
          // The filename is already restricted to this private outbox and a
          // sha256 basename, so a malformed entry is safe to remove. Keeping
          // it would permanently starve newer valid responses behind it.
          try { fs.unlinkSync(entry.filePath) } catch { /* retry on next scan */ }
          return null
        })
        .filter(Boolean)
    } catch { return [] }
  }

  function acknowledge(responseId) {
    if (!/^[a-f0-9]{64}$/.test(String(responseId || ''))) return
    try { fs.unlinkSync(path.join(directory, `${responseId}.json`)) } catch (error) {
      if (!error || error.code !== 'ENOENT') throw error
    }
  }

  function prune() {
    let items
    try {
      const directoryEntries = fs.readdirSync(directory, { withFileTypes: true })
      const staleBeforeMs = Date.now() - 60 * 60 * 1000
      for (const entry of directoryEntries) {
        if (!entry.isFile() || !/^\.[a-f0-9]{64}\.\d+\.tmp$/.test(entry.name)) continue
        const temporaryPath = path.join(directory, entry.name)
        try {
          if (fs.statSync(temporaryPath).mtimeMs < staleBeforeMs) fs.unlinkSync(temporaryPath)
        } catch { /* best effort */ }
      }
      items = entries()
    } catch { return }
    let totalBytes = items.reduce((sum, item) => sum + item.size, 0)
    while (items.length > maxFiles || totalBytes > maxTotalBytes) {
      const oldest = items.shift()
      if (!oldest) break
      try {
        fs.unlinkSync(oldest.filePath)
        totalBytes -= oldest.size
      } catch { /* retry on next write */ }
    }
  }

  function entries() {
    return fs.readdirSync(directory, { withFileTypes: true })
      .filter((entry) => entry.isFile() && /^[a-f0-9]{64}\.json$/.test(entry.name))
      .map((entry) => {
        const filePath = path.join(directory, entry.name)
        const info = fs.statSync(filePath)
        return { filePath, modifiedAtMs: info.mtimeMs, name: entry.name, size: info.size }
      })
      .sort((left, right) => left.modifiedAtMs - right.modifiedAtMs || left.name.localeCompare(right.name))
  }
}

function requireId(value) {
  const normalized = String(value || '').trim()
  if (!normalized || normalized.length > 128 || /[\r\n]/.test(normalized)) throw new TypeError('requestId_invalid')
  return normalized
}

function requireLeaseId(value) {
  if (typeof value !== 'string' || value !== value.trim()
      || !value || value.length > 64 || /[\r\n]/.test(value)) throw new TypeError('leaseId_invalid')
  return value
}
