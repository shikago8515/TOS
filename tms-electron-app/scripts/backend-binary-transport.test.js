const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')
const { MessageChannel } = require('node:worker_threads')

const {
  BackendBinaryTransportError,
  MAX_BLOB_BYTES,
  createBackendBinaryTransport,
  normalizeBinaryRoute,
} = require('../backend-binary-transport')

const remoteBaseUrl = 'https://tos.example.test/tos/desktop-api'

test('allows only registered method and path combinations on the pinned HTTPS backend', () => {
  assert.equal(
    normalizeBinaryRoute({ method: 'POST', path: '/api/eric/process' }, remoteBaseUrl, 'multipart').url,
    'https://tos.example.test/tos/desktop-api/api/eric/process',
  )
  assert.equal(
    normalizeBinaryRoute({ method: 'GET', path: '/api/process-history/files/file-1/download?inline=0' }, remoteBaseUrl, 'blob').url,
    'https://tos.example.test/tos/desktop-api/api/process-history/files/file-1/download?inline=0',
  )
  assert.equal(
    normalizeBinaryRoute({ method: 'GET', path: '/api/system/config/po-auto-download/template/download' }, remoteBaseUrl, 'file').url,
    'https://tos.example.test/tos/desktop-api/api/system/config/po-auto-download/template/download',
  )
  assert.equal(
    normalizeBinaryRoute({ method: 'POST', path: '/api/download-center/files/batch-download' }, remoteBaseUrl, 'file').url,
    'https://tos.example.test/tos/desktop-api/api/download-center/files/batch-download',
  )
  assert.throws(
    () => normalizeBinaryRoute({ method: 'GET', path: '/api/download-center/files/batch-download' }, remoteBaseUrl, 'blob'),
    (error) => error instanceof BackendBinaryTransportError
      && error.code === 'BACKEND_METHOD_DENIED',
  )
  assert.throws(
    () => normalizeBinaryRoute({ method: 'POST', path: '/api/process-history/files/file-1/download' }, remoteBaseUrl, 'file'),
    (error) => error instanceof BackendBinaryTransportError
      && error.code === 'BACKEND_METHOD_DENIED',
  )
  assert.throws(
    () => normalizeBinaryRoute({ method: 'POST', path: '/api/download-center/files/batch-download?redirect=1' }, remoteBaseUrl, 'file'),
    (error) => error instanceof BackendBinaryTransportError
      && error.code === 'BACKEND_PATH_DENIED',
  )

  for (const request of [
    { method: 'POST', path: 'https://evil.example.test/api/eric/process' },
    { method: 'POST', path: '/api/%2e%2e/actuator/env' },
    { method: 'POST', path: '/api/admin/users' },
    { method: 'GET', path: '/api/eric/process' },
    { method: 'POST', path: '/api/eric/process#fragment' },
  ]) {
    assert.throws(
      () => normalizeBinaryRoute(request, remoteBaseUrl, 'multipart'),
      (error) => error instanceof BackendBinaryTransportError
        && ['BACKEND_METHOD_DENIED', 'BACKEND_PATH_DENIED'].includes(error.code),
    )
  }

  assert.throws(
    () => normalizeBinaryRoute({
      method: 'GET',
      path: '/api/system/config/po-auto-download/template/download/extra',
    }, remoteBaseUrl, 'file'),
    (error) => error instanceof BackendBinaryTransportError
      && error.code === 'BACKEND_PATH_DENIED',
  )

  for (const pathWithCredential of [
    '/api/process-history/files/file-1/download?token=secret',
    '/api/process-history/files/file-1/download?%74oken=secret',
    '/api/process-history/files/file-1/download?access_token=secret',
    '/api/process-history/files/file-1/download?password=secret',
    '/api/process-history/files/file-1/download?authorization=Bearer%20secret',
    '/api/process-history/files/file-1/download?signature=secret',
  ]) {
    assert.throws(
      () => normalizeBinaryRoute({ method: 'GET', path: pathWithCredential }, remoteBaseUrl, 'blob'),
      (error) => error instanceof BackendBinaryTransportError
        && error.code === 'BACKEND_CREDENTIALS_DENIED',
    )
  }
})

test('streams the allowlisted download-center JSON POST directly to Downloads with bearer auth', async () => {
  const downloadsDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'tos-binary-batch-download-'))
  const requests = []
  const transport = createBackendBinaryTransport({
    baseUrl: remoteBaseUrl,
    fetchImpl: async (url, options) => {
      requests.push({ url, options })
      return new Response(new Uint8Array([0x50, 0x4b, 0x03, 0x04]), {
        headers: {
          'content-type': 'application/zip',
          'content-disposition': 'attachment; filename="TOS-files.zip"',
        },
      })
    },
    getAuthorizationHeader: () => 'Bearer main-process-only',
    getDownloadsDirectory: () => downloadsDirectory,
  })

  const result = await transport.handleFileDownload({}, {
    method: 'POST',
    path: '/api/download-center/files/batch-download?admin=true',
    body: { fileIds: [9, 4, 9] },
    fallbackFilename: 'fallback.zip',
    requestId: 'download-batch-request-0001',
  })

  assert.equal(result.ok, true)
  assert.equal(result.filename, 'TOS-files.zip')
  assert.equal(requests[0].url, `${remoteBaseUrl}/api/download-center/files/batch-download?admin=true`)
  assert.equal(requests[0].options.method, 'POST')
  assert.equal(requests[0].options.headers.Authorization, 'Bearer main-process-only')
  assert.equal(requests[0].options.headers['Content-Type'], 'application/json')
  assert.equal(requests[0].options.body, JSON.stringify({ fileIds: [9, 4] }))
  assert.deepEqual([...await fs.readFile(path.join(downloadsDirectory, result.filename))], [0x50, 0x4b, 0x03, 0x04])

  for (const body of [
    {},
    { fileIds: [] },
    { fileIds: [0] },
    { fileIds: Array.from({ length: 1001 }, (_, index) => index + 1) },
    { fileIds: [1], token: 'must-not-cross-ipc' },
  ]) {
    await assert.rejects(
      () => transport.handleFileDownload({}, {
        method: 'POST',
        path: '/api/download-center/files/batch-download',
        body,
        fallbackFilename: 'invalid.zip',
        requestId: `download-invalid-${String(body.fileIds?.length || 0).padStart(4, '0')}-request`,
      }),
      (error) => error.code === 'BACKEND_REQUEST_INVALID',
    )
  }
  assert.equal(requests.length, 1)
  await fs.rm(downloadsDirectory, { recursive: true, force: true })
})

test('streams multipart files with pull acknowledgements, duplicate fields, progress, and main-process bearer', async () => {
  const downloadsDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'tos-binary-upload-'))
  const requests = []
  const transport = createBackendBinaryTransport({
    baseUrl: remoteBaseUrl,
    fetchImpl: async (url, options) => {
      const chunks = []
      for await (const chunk of options.body) chunks.push(Buffer.from(chunk))
      requests.push({ url, options, body: Buffer.concat(chunks).toString('utf8') })
      return new Response(JSON.stringify({ success: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    },
    getAuthorizationHeader: () => 'Bearer main-process-only',
    getDownloadsDirectory: () => downloadsDirectory,
  })
  const channel = new MessageChannel()
  const sources = [
    [Buffer.from('first-file')],
    [Buffer.from('second-file')],
  ]
  const sourceOffsets = [0, 0]
  const progress = []
  const resultPromise = respondToUploadPort(channel.port2, ({ fileIndex }) => {
    const offset = sourceOffsets[fileIndex]
    const chunk = sources[fileIndex][offset]
    sourceOffsets[fileIndex] += 1
    return chunk || null
  }, progress)

  await transport.handleMultipart({}, {
    method: 'POST',
    path: '/api/eric/process',
    parts: [
      { kind: 'field', name: 'mode', value: 'compare' },
      { kind: 'field', name: 'mode', value: 'strict' },
      {
        kind: 'file', name: 'price_files', fileIndex: 0, filename: 'one.xlsx',
        contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        size: Buffer.byteLength('first-file'),
      },
      {
        kind: 'file', name: 'price_files', fileIndex: 1, filename: 'two.xlsx',
        contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        size: Buffer.byteLength('second-file'),
      },
    ],
  }, channel.port1)

  const result = await resultPromise
  assert.equal(result.ok, true)
  assert.equal(requests[0].url, `${remoteBaseUrl}/api/eric/process`)
  assert.equal(requests[0].options.headers.Authorization, 'Bearer main-process-only')
  assert.equal(requests[0].options.credentials, 'omit')
  assert.equal(requests[0].options.redirect, 'error')
  assert.match(requests[0].body, /name="mode"\r\n\r\ncompare/)
  assert.match(requests[0].body, /name="mode"\r\n\r\nstrict/)
  assert.match(requests[0].body, /name="price_files"; filename="one.xlsx"/)
  assert.match(requests[0].body, /name="price_files"; filename="two.xlsx"/)
  assert.match(requests[0].body, /first-file/)
  assert.match(requests[0].body, /second-file/)
  assert.equal(progress.at(-1).loaded, Buffer.byteLength('first-filesecond-file'))
  await fs.rm(downloadsDirectory, { recursive: true, force: true })
})

test('accepts a 100 MiB aggregate upload without buffering it in the renderer request', async () => {
  const downloadsDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'tos-binary-large-upload-'))
  let consumedBytes = 0
  const transport = createBackendBinaryTransport({
    baseUrl: remoteBaseUrl,
    fetchImpl: async (_url, options) => {
      for await (const chunk of options.body) consumedBytes += chunk.byteLength
      return new Response('{}', { headers: { 'content-type': 'application/json' } })
    },
    getDownloadsDirectory: () => downloadsDirectory,
  })
  const channel = new MessageChannel()
  const fileSize = 100 * 1024 * 1024
  let remaining = fileSize
  const resultPromise = respondToUploadPort(channel.port2, ({ maximumBytes }) => {
    if (remaining === 0) return null
    const length = Math.min(maximumBytes, remaining)
    remaining -= length
    return Buffer.alloc(length, 0x61)
  })

  await transport.handleMultipart({}, {
    method: 'POST',
    path: '/api/jane/process',
    parts: [{
      kind: 'file', name: 'files', fileIndex: 0, filename: 'large.xlsx',
      contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      size: fileSize,
    }],
  }, channel.port1)

  const result = await resultPromise
  assert.equal(result.ok, true)
  assert.ok(consumedBytes > fileSize, 'multipart framing should be included without buffering file bytes')
  await fs.rm(downloadsDirectory, { recursive: true, force: true })
})

test('times out an idle multipart source and supports renderer cancellation', async () => {
  const downloadsDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'tos-binary-timeout-'))
  const transport = createBackendBinaryTransport({
    baseUrl: remoteBaseUrl,
    fetchImpl: async (_url, options) => {
      for await (const _chunk of options.body) {
        // Consume the stream so the main process requests renderer chunks.
      }
      return new Response('{}')
    },
    getDownloadsDirectory: () => downloadsDirectory,
  })
  const timeoutChannel = new MessageChannel()
  const timeoutResult = waitForResult(timeoutChannel.port2)
  await transport.handleMultipart({}, {
    method: 'POST',
    path: '/api/jane/process',
    uploadIdleTimeoutMs: 5,
    parts: [{
      kind: 'file', name: 'file', fileIndex: 0, filename: 'idle.xlsx',
      contentType: 'application/octet-stream', size: 1,
    }],
  }, timeoutChannel.port1)
  assert.match((await timeoutResult).errorCode, /^BACKEND_(?:UPLOAD|STREAM)_TIMEOUT$/)

  const cancelChannel = new MessageChannel()
  const cancelResult = waitForResult(cancelChannel.port2, (message) => {
    if (message.type === 'pull') cancelChannel.port2.postMessage({ type: 'cancel' })
  })
  await transport.handleMultipart({}, {
    method: 'POST',
    path: '/api/jane/process',
    parts: [{
      kind: 'file', name: 'file', fileIndex: 0, filename: 'cancel.xlsx',
      contentType: 'application/octet-stream', size: 1,
    }],
  }, cancelChannel.port1)
  assert.equal((await cancelResult).errorCode, 'BACKEND_REQUEST_ABORTED')

  const processingTransport = createBackendBinaryTransport({
    baseUrl: remoteBaseUrl,
    fetchImpl: async (_url, options) => {
      for await (const _chunk of options.body) {
        // 上传完成后模拟后端一直处理中，直到 processing timeout 取消请求。
      }
      return await new Promise((_resolve, reject) => {
        if (options.signal.aborted) {
          reject(options.signal.reason)
          return
        }
        options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true })
      })
    },
    getDownloadsDirectory: () => downloadsDirectory,
  })
  const processingChannel = new MessageChannel()
  const processingResult = respondToUploadPort(processingChannel.port2, () => null)
  await processingTransport.handleMultipart({}, {
    method: 'POST',
    path: '/api/jane/process',
    processingTimeoutMs: 5,
    parts: [{ kind: 'field', name: 'mode', value: 'compare' }],
  }, processingChannel.port1)
  assert.equal((await processingResult).errorCode, 'BACKEND_PROCESSING_TIMEOUT')
  await fs.rm(downloadsDirectory, { recursive: true, force: true })
})

test('clears the shared main-process session when a multipart upload returns 401', async () => {
  const downloadsDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'tos-binary-upload-401-'))
  let clearCount = 0
  const transport = createBackendBinaryTransport({
    baseUrl: remoteBaseUrl,
    fetchImpl: async (_url, options) => {
      for await (const _chunk of options.body) {
        // 消费完整 multipart body 后返回会话失效。
      }
      return new Response(JSON.stringify({ detail: 'Unauthorized' }), {
        status: 401,
        headers: { 'content-type': 'application/json' },
      })
    },
    clearSession: () => { clearCount += 1 },
    getDownloadsDirectory: () => downloadsDirectory,
  })
  const channel = new MessageChannel()
  const resultPromise = waitForResult(channel.port2)
  await transport.handleMultipart({}, {
    method: 'POST',
    path: '/api/jane/process',
    parts: [{ kind: 'field', name: 'mode', value: 'compare' }],
  }, channel.port1)

  assert.equal((await resultPromise).status, 401)
  assert.equal(clearCount, 1)
  await fs.rm(downloadsDirectory, { recursive: true, force: true })
})

test('streams blob chunks with acknowledgement, enforces 128 MiB, and clears session on 401', async () => {
  const downloadsDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'tos-binary-blob-'))
  let clearCount = 0
  let call = 0
  const transport = createBackendBinaryTransport({
    baseUrl: remoteBaseUrl,
    fetchImpl: async () => {
      call += 1
      if (call === 1) {
        return new Response(new Uint8Array([1, 2, 3, 4]), {
          headers: { 'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' },
        })
      }
      if (call === 2) {
        return new Response(new Uint8Array([1]), {
          headers: {
            'content-type': 'application/octet-stream',
            'content-length': String(MAX_BLOB_BYTES + 1),
          },
        })
      }
      return new Response(JSON.stringify({ detail: 'Unauthorized' }), {
        status: 401,
        headers: { 'content-type': 'application/json' },
      })
    },
    clearSession: () => { clearCount += 1 },
    getDownloadsDirectory: () => downloadsDirectory,
  })

  const successChannel = new MessageChannel()
  const received = []
  const successResult = waitForResult(successChannel.port2, (message) => {
    if (message.type !== 'blob-chunk') return
    received.push(...new Uint8Array(message.data))
    successChannel.port2.postMessage({ type: 'ack', sequence: message.sequence })
  })
  await transport.handleBlob({}, {
    method: 'GET',
    path: '/api/process-history/files/file-1/download',
  }, successChannel.port1)
  assert.equal((await successResult).ok, true)
  assert.deepEqual(received, [1, 2, 3, 4])

  const largeChannel = new MessageChannel()
  const largeResult = waitForResult(largeChannel.port2)
  await transport.handleBlob({}, {
    method: 'GET', path: '/api/process-history/files/file-1/download',
  }, largeChannel.port1)
  assert.equal((await largeResult).errorCode, 'BACKEND_RESPONSE_TOO_LARGE')

  const unauthorizedChannel = new MessageChannel()
  const unauthorizedResult = waitForResult(unauthorizedChannel.port2)
  await transport.handleBlob({}, {
    method: 'GET', path: '/api/process-history/files/file-1/download',
  }, unauthorizedChannel.port1)
  assert.equal((await unauthorizedResult).status, 401)
  assert.equal(clearCount, 1)
  await fs.rm(downloadsDirectory, { recursive: true, force: true })
})

test('downloads to a conflict-safe filename through a .part file and rejects HTML or empty responses', async () => {
  const downloadsDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'tos-binary-download-'))
  await fs.writeFile(path.join(downloadsDirectory, 'result.xlsx'), 'existing')
  const responses = [
    new Response(new Uint8Array([0x50, 0x4b, 0x03, 0x04]), {
      headers: {
        'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'content-disposition': 'attachment; filename="result.xlsx"',
      },
    }),
    new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('<'))
        controller.enqueue(new TextEncoder().encode('html><form>login</form></html>'))
        controller.close()
      },
    }), { headers: { 'content-type': 'application/octet-stream' } }),
    new Response('<!-- SSO redirect -->\n<html><body>login</body></html>', {
      headers: { 'content-type': 'application/octet-stream' },
    }),
    new Response('<script>location.href="/login"</script>', {
      headers: { 'content-type': 'application/octet-stream' },
    }),
    new Response('<meta http-equiv="refresh" content="0;url=/login">', {
      headers: { 'content-type': 'application/octet-stream' },
    }),
    new Response(null, { headers: { 'content-type': 'application/octet-stream' } }),
  ]
  const transport = createBackendBinaryTransport({
    baseUrl: remoteBaseUrl,
    fetchImpl: async () => responses.shift(),
    getDownloadsDirectory: () => downloadsDirectory,
  })

  const saved = await transport.handleFileDownload({}, {
    method: 'GET', path: '/api/process-history/files/file-1/download',
    fallbackFilename: 'fallback.xlsx', requestId: 'download-request-0001',
  })
  assert.equal(saved.filename, 'result (1).xlsx')
  assert.deepEqual(
    new Uint8Array(await fs.readFile(path.join(downloadsDirectory, saved.filename))),
    new Uint8Array([0x50, 0x4b, 0x03, 0x04]),
  )
  assert.deepEqual((await fs.readdir(downloadsDirectory)).filter((name) => name.endsWith('.part')), [])

  await assert.rejects(
    () => transport.handleFileDownload({}, {
      method: 'GET', path: '/api/process-history/files/file-1/download',
      fallbackFilename: 'login.xlsx', requestId: 'download-request-0002',
    }),
    (error) => error.code === 'BACKEND_UNEXPECTED_HTML',
  )
  for (const requestId of ['download-request-0003', 'download-request-0004', 'download-request-0005']) {
    await assert.rejects(
      () => transport.handleFileDownload({}, {
        method: 'GET', path: '/api/process-history/files/file-1/download',
        fallbackFilename: 'login.xlsx', requestId,
      }),
      (error) => error.code === 'BACKEND_UNEXPECTED_HTML',
    )
  }
  await assert.rejects(
    () => transport.handleFileDownload({}, {
      method: 'GET', path: '/api/process-history/files/file-1/download',
      fallbackFilename: 'empty.xlsx', requestId: 'download-request-0006',
    }),
    (error) => error.code === 'BACKEND_EMPTY_RESPONSE',
  )
  assert.deepEqual((await fs.readdir(downloadsDirectory)).filter((name) => name.endsWith('.part')), [])
  await fs.rm(downloadsDirectory, { recursive: true, force: true })
})

test('allocates distinct target names for concurrent downloads with the same server filename', async () => {
  const downloadsDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'tos-binary-download-concurrent-'))
  let waitingReaders = 0
  let releaseReaders
  const readersReady = new Promise((resolve) => {
    releaseReaders = resolve
  })
  const createResponse = () => {
    let sent = false
    return {
      ok: true,
      status: 200,
      statusText: 'OK',
      headers: new Headers({
        'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'content-disposition': 'attachment; filename="collision.xlsx"',
      }),
      body: {
        getReader() {
          return {
            async read() {
              if (sent) return { done: true, value: undefined }
              sent = true
              waitingReaders += 1
              if (waitingReaders === 2) releaseReaders()
              await readersReady
              return { done: false, value: new Uint8Array([0x50, 0x4b, 0x03, 0x04]) }
            },
            async cancel() {},
            releaseLock() {},
          }
        },
      },
    }
  }
  const transport = createBackendBinaryTransport({
    baseUrl: remoteBaseUrl,
    fetchImpl: async () => createResponse(),
    getDownloadsDirectory: () => downloadsDirectory,
  })

  const downloads = await Promise.all([
    transport.handleFileDownload({}, {
      method: 'GET', path: '/api/process-history/files/file-1/download',
      fallbackFilename: 'first.xlsx', requestId: 'download-concurrent-0001',
    }),
    transport.handleFileDownload({}, {
      method: 'GET', path: '/api/process-history/files/file-2/download',
      fallbackFilename: 'second.xlsx', requestId: 'download-concurrent-0002',
    }),
  ])

  assert.deepEqual(
    downloads.map((result) => result.filename).sort(),
    ['collision (1).xlsx', 'collision.xlsx'],
  )
  assert.deepEqual(
    (await fs.readdir(downloadsDirectory)).filter((name) => !name.endsWith('.part')).sort(),
    ['collision (1).xlsx', 'collision.xlsx'],
  )
  await fs.rm(downloadsDirectory, { recursive: true, force: true })
})

test('keeps multipart processing timeout and cancellation active while reading the response body', async () => {
  const downloadsDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'tos-binary-upload-response-body-'))
  const responseBodyStarts = [createDeferred(), createDeferred()]
  let responseIndex = 0
  const createPendingResponse = () => {
    const bodyStart = responseBodyStarts[responseIndex]
    responseIndex += 1
    return new Response(new ReadableStream({
      pull() {
        bodyStart.resolve()
      },
    }), { headers: { 'content-type': 'application/json' } })
  }
  const transport = createBackendBinaryTransport({
    baseUrl: remoteBaseUrl,
    fetchImpl: async (_url, options) => {
      for await (const _chunk of options.body) {
        // Consume the complete multipart request before returning response headers.
      }
      return createPendingResponse()
    },
    getDownloadsDirectory: () => downloadsDirectory,
  })

  const timeoutChannel = new MessageChannel()
  const timeoutResult = waitForResult(timeoutChannel.port2)
  await transport.handleMultipart({}, {
    method: 'POST',
    path: '/api/eric/process',
    parts: [{ kind: 'field', name: 'mode', value: 'timeout' }],
    processingTimeoutMs: 5,
  }, timeoutChannel.port1)
  assert.equal((await timeoutResult).errorCode, 'BACKEND_PROCESSING_TIMEOUT')

  const cancelChannel = new MessageChannel()
  const cancelResult = waitForResult(cancelChannel.port2)
  const cancelRequest = transport.handleMultipart({}, {
    method: 'POST',
    path: '/api/eric/process',
    parts: [{ kind: 'field', name: 'mode', value: 'cancel' }],
  }, cancelChannel.port1)
  await responseBodyStarts[1].promise
  cancelChannel.port2.postMessage({ type: 'cancel' })
  await cancelRequest
  assert.equal((await cancelResult).errorCode, 'BACKEND_REQUEST_ABORTED')
  await fs.rm(downloadsDirectory, { recursive: true, force: true })
})

test('applies download idle timeout to a non-success response body', async () => {
  const downloadsDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'tos-binary-download-error-body-'))
  const transport = createBackendBinaryTransport({
    baseUrl: remoteBaseUrl,
    fetchImpl: async () => new Response(new ReadableStream({
      pull() {},
    }), {
      status: 503,
      headers: { 'content-type': 'application/json' },
    }),
    getDownloadsDirectory: () => downloadsDirectory,
  })

  await assert.rejects(
    () => transport.handleFileDownload({}, {
      method: 'GET', path: '/api/process-history/files/file-1/download',
      fallbackFilename: 'unavailable.xlsx', idleTimeoutMs: 5, requestId: 'download-error-body-0001',
    }),
    (error) => error.code === 'BACKEND_DOWNLOAD_TIMEOUT',
  )
  assert.deepEqual((await fs.readdir(downloadsDirectory)).filter((name) => name.endsWith('.part')), [])
  await fs.rm(downloadsDirectory, { recursive: true, force: true })
})

test('times out and cancels direct file downloads without leaving a partial file', async () => {
  const downloadsDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'tos-binary-download-timeout-'))
  const transport = createBackendBinaryTransport({
    baseUrl: remoteBaseUrl,
    fetchImpl: async (_url, options) => await new Promise((_resolve, reject) => {
      if (options.signal.aborted) {
        reject(options.signal.reason)
        return
      }
      options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true })
    }),
    getDownloadsDirectory: () => downloadsDirectory,
  })

  await assert.rejects(
    () => transport.handleFileDownload({}, {
      method: 'GET', path: '/api/process-history/files/file-1/download',
      fallbackFilename: 'timeout.xlsx', idleTimeoutMs: 5, requestId: 'download-timeout-0001',
    }),
    (error) => error.code === 'BACKEND_DOWNLOAD_TIMEOUT',
  )

  const canceledDownload = transport.handleFileDownload({}, {
    method: 'GET', path: '/api/process-history/files/file-1/download',
    fallbackFilename: 'canceled.xlsx', requestId: 'download-cancel-0001',
  })
  assert.equal(transport.cancel('download-cancel-0001'), true)
  await assert.rejects(canceledDownload, (error) => error.code === 'BACKEND_REQUEST_ABORTED')
  assert.deepEqual((await fs.readdir(downloadsDirectory)).filter((name) => name.endsWith('.part')), [])
  await fs.rm(downloadsDirectory, { recursive: true, force: true })
})

function respondToUploadPort(port, readChunk, progress = []) {
  return waitForResult(port, (message) => {
    if (message.type === 'upload-progress') {
      progress.push(message)
      return
    }
    if (message.type !== 'pull') return
    const chunk = readChunk(message)
    if (!chunk) {
      port.postMessage({
        type: 'chunk', fileIndex: message.fileIndex, sequence: message.sequence, done: true,
      })
      return
    }
    const bytes = new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength)
    const transferable = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
    port.postMessage({
      type: 'chunk', fileIndex: message.fileIndex, sequence: message.sequence,
      done: false, data: transferable,
    }, [transferable])
  })
}

function waitForResult(port, onMessage = () => undefined) {
  port.start()
  return new Promise((resolve) => {
    port.on('message', (message) => {
      onMessage(message)
      if (message.type === 'result') resolve(message.response)
    })
  })
}

function createDeferred() {
  let resolve
  const promise = new Promise((promiseResolve) => {
    resolve = promiseResolve
  })
  return { promise, resolve }
}
