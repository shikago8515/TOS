const { randomUUID } = require('node:crypto')

const MAX_BLOB_BYTES = 128 * 1024 * 1024

function createBackendBinaryPreload({ ipcRenderer, MessageChannelImpl = globalThis.MessageChannel }) {
  if (!ipcRenderer || typeof ipcRenderer.postMessage !== 'function') {
    throw new TypeError('ipcRenderer.postMessage must be available')
  }
  if (typeof MessageChannelImpl !== 'function') {
    throw new TypeError('MessageChannel must be available')
  }

  return {
    backendMultipartRequest(request) {
      return runMultipartRequest(ipcRenderer, MessageChannelImpl, request)
    },
    backendBlobRequest(request) {
      return runBlobRequest(ipcRenderer, MessageChannelImpl, request)
    },
    backendFileDownload(request) {
      return runFileDownload(ipcRenderer, request)
    },
  }
}

function runMultipartRequest(ipcRenderer, MessageChannelImpl, request) {
  const parts = Array.isArray(request?.parts) ? request.parts : []
  const files = parts.filter((part) => part && part.kind === 'file')
  const metadata = {
    method: request?.method,
    path: request?.path,
    uploadIdleTimeoutMs: request?.uploadIdleTimeoutMs,
    processingTimeoutMs: request?.processingTimeoutMs,
    parts: parts.map((part) => part?.kind === 'file'
      ? {
          kind: 'file',
          name: part.name,
          fileIndex: part.fileIndex,
          filename: part.filename,
          contentType: part.contentType,
          size: part.size,
        }
      : {
          kind: 'field',
          name: part?.name,
          value: part?.value,
        }),
  }
  const channel = new MessageChannelImpl()
  let settled = false
  let lastProgress = -1

  return new Promise((resolve) => {
    const cleanup = attachPortMessage(channel.port1, async (rawMessage) => {
      const message = normalizePortMessage(rawMessage)
      if (!message || settled) return
      if (message.type === 'pull') {
        const file = files[message.fileIndex]
        if (!file || typeof file.readChunk !== 'function') {
          channel.port1.postMessage({
            type: 'source-error',
            fileIndex: message.fileIndex,
            sequence: message.sequence,
          })
          return
        }
        try {
          const chunk = await file.readChunk(message.maximumBytes)
          if (chunk === null || chunk === undefined) {
            channel.port1.postMessage({
              type: 'chunk',
              fileIndex: message.fileIndex,
              sequence: message.sequence,
              done: true,
            })
            return
          }
          const transferable = toTransferableArrayBuffer(chunk)
          channel.port1.postMessage({
            type: 'chunk',
            fileIndex: message.fileIndex,
            sequence: message.sequence,
            done: false,
            data: transferable,
          }, [transferable])
        } catch (_error) {
          channel.port1.postMessage({
            type: 'source-error',
            fileIndex: message.fileIndex,
            sequence: message.sequence,
          })
        }
        return
      }
      if (message.type === 'upload-progress') {
        if (typeof request?.onProgress === 'function') {
          const percentage = message.total > 0
            ? Math.round((Number(message.loaded) / Number(message.total)) * 100)
            : 100
          lastProgress = Math.min(100, Math.max(0, percentage))
          try {
            request.onProgress(lastProgress)
          } catch (_error) {
            // UI 进度回调异常不能破坏上传背压协议。
          }
        }
        return
      }
      if (message.type === 'result') {
        settled = true
        cleanup()
        closePort(channel.port1)
        if (message.response?.ok && lastProgress < 100 && typeof request?.onProgress === 'function') {
          try {
            request.onProgress(100)
          } catch (_error) {
            // UI 进度回调异常不能改变已完成的上传结果。
          }
        }
        resolve(message.response)
      }
    })

    observeAbort(request?.abortPromise, () => {
      if (!settled) channel.port1.postMessage({ type: 'cancel' })
    })
    channel.port1.start?.()
    ipcRenderer.postMessage('backend:multipart-request', metadata, [channel.port2])
  })
}

function runBlobRequest(ipcRenderer, MessageChannelImpl, request) {
  const channel = new MessageChannelImpl()
  const chunks = []
  let byteLength = 0
  let expectedSequence = 0
  let settled = false
  let lastProgress = -1

  return new Promise((resolve) => {
    const cleanup = attachPortMessage(channel.port1, (rawMessage) => {
      const message = normalizePortMessage(rawMessage)
      if (!message || settled) return
      if (message.type === 'blob-chunk') {
        if (message.sequence !== expectedSequence) {
          settled = true
          channel.port1.postMessage({ type: 'cancel' })
          cleanup()
          closePort(channel.port1)
          resolve(binaryProtocolError('The backend download stream sequence was invalid.'))
          return
        }
        try {
          const bytes = toUint8Array(message.data)
          byteLength += bytes.byteLength
          if (byteLength > MAX_BLOB_BYTES) {
            throw new Error('blob limit exceeded')
          }
          chunks.push(bytes)
          if (typeof request?.onProgress === 'function') {
            const percentage = Number(message.total) > 0
              ? Math.round((Number(message.loaded) / Number(message.total)) * 100)
              : 0
            lastProgress = Math.min(100, Math.max(0, percentage))
            try {
              request.onProgress(lastProgress)
            } catch (_error) {
              // UI 进度回调异常不能破坏下载确认协议。
            }
          }
        } catch (_error) {
          settled = true
          channel.port1.postMessage({ type: 'cancel' })
          cleanup()
          closePort(channel.port1)
          resolve(binaryProtocolError('The backend file response exceeds the 128 MiB in-memory limit.'))
          return
        }
        channel.port1.postMessage({ type: 'ack', sequence: expectedSequence })
        expectedSequence += 1
        return
      }
      if (message.type === 'result') {
        settled = true
        cleanup()
        closePort(channel.port1)
        let response = message.response && typeof message.response === 'object'
          ? { ...message.response }
          : binaryProtocolError('The backend returned an invalid binary response.')
        if (response.ok && Number(response.byteLength) !== byteLength) {
          response = binaryProtocolError('The backend download stream size was invalid.')
        } else if (response.ok) {
          response.body = concatenateChunks(chunks, byteLength).buffer
          if (lastProgress < 100 && typeof request?.onProgress === 'function') {
            try {
              request.onProgress(100)
            } catch (_error) {
              // UI 进度回调异常不能改变已完成的下载结果。
            }
          }
        }
        resolve(response)
      }
    })

    observeAbort(request?.abortPromise, () => {
      if (!settled) channel.port1.postMessage({ type: 'cancel' })
    })
    channel.port1.start?.()
    ipcRenderer.postMessage('backend:blob-request', {
      method: request?.method,
      path: request?.path,
      body: request?.body,
      idleTimeoutMs: request?.idleTimeoutMs,
    }, [channel.port2])
  })
}

async function runFileDownload(ipcRenderer, request) {
  const requestId = randomUUID()
  let settled = false
  const progressListener = (_event, progress) => {
    if (progress?.requestId !== requestId || typeof request?.onProgress !== 'function') return
    const percentage = Number(progress.total) > 0
      ? Math.round((Number(progress.loaded) / Number(progress.total)) * 100)
      : Number(progress.completed) === 1 ? 100 : 0
    try {
      request.onProgress(Math.min(100, Math.max(0, percentage)))
    } catch (_error) {
      // UI 进度回调异常不能中止正在落盘的文件。
    }
  }
  ipcRenderer.on?.('backend:file-download-progress', progressListener)
  observeAbort(request?.abortPromise, () => {
    if (!settled) ipcRenderer.send('backend:cancel-request', requestId)
  })
  try {
    return await ipcRenderer.invoke('backend:file-download', {
      method: request?.method || 'GET',
      path: request?.path,
      body: request?.body,
      fallbackFilename: request?.fallbackFilename,
      idleTimeoutMs: request?.idleTimeoutMs,
      requestId,
    })
  } finally {
    settled = true
    ipcRenderer.removeListener?.('backend:file-download-progress', progressListener)
  }
}

function attachPortMessage(port, listener) {
  if (typeof port.on === 'function') {
    port.on('message', listener)
    return () => port.removeListener?.('message', listener)
  }
  const eventListener = (event) => listener(event)
  port.addEventListener('message', eventListener)
  return () => port.removeEventListener('message', eventListener)
}

function normalizePortMessage(value) {
  if (value && typeof value === 'object' && [
    'blob-chunk',
    'pull',
    'result',
    'upload-progress',
  ].includes(value.type)) return value
  return value && typeof value === 'object' ? value.data : undefined
}

function toTransferableArrayBuffer(value) {
  const bytes = toUint8Array(value)
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
}

function toUint8Array(value) {
  if (value instanceof Uint8Array) return value
  if (value instanceof ArrayBuffer) return new Uint8Array(value)
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
  }
  throw new TypeError('Binary stream chunks must contain bytes.')
}

function concatenateChunks(chunks, byteLength) {
  const result = new Uint8Array(byteLength)
  let offset = 0
  for (const chunk of chunks) {
    result.set(chunk, offset)
    offset += chunk.byteLength
  }
  return result
}

function observeAbort(abortPromise, callback) {
  if (!abortPromise || typeof abortPromise.then !== 'function') return
  void Promise.resolve(abortPromise).then(callback, () => undefined)
}

function closePort(port) {
  try {
    port.close?.()
  } catch (_error) {
    // 对端已关闭时无需重复处理。
  }
}

function binaryProtocolError(message) {
  return {
    ok: false,
    status: 0,
    statusText: '',
    headers: {},
    bodyText: '',
    errorCode: 'BACKEND_STREAM_PROTOCOL_ERROR',
    message,
  }
}

module.exports = {
  createBackendBinaryPreload,
  runBlobRequest,
  runFileDownload,
  runMultipartRequest,
}
