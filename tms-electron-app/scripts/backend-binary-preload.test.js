const assert = require('node:assert/strict')
const test = require('node:test')
const { MessageChannel } = require('node:worker_threads')

const { createBackendBinaryPreload } = require('../backend-binary-preload')

test('preload pumps upload chunks only after main-process pull messages', async () => {
  const chunks = [new TextEncoder().encode('chunk-one').buffer, null]
  const readChunk = test.mock.fn(async () => chunks.shift())
  const progress = []
  let transferredMetadata
  const ipcRenderer = {
    postMessage(channel, metadata, ports) {
      assert.equal(channel, 'backend:multipart-request')
      transferredMetadata = metadata
      const port = ports[0]
      port.start()
      let sequence = 0
      port.on('message', (message) => {
        if (message.type !== 'chunk') return
        if (!message.done) {
          assert.equal(new TextDecoder().decode(message.data), 'chunk-one')
          sequence += 1
          port.postMessage({ type: 'upload-progress', loaded: 9, total: 9 })
          port.postMessage({ type: 'pull', fileIndex: 0, sequence, maximumBytes: 1024 })
          return
        }
        port.postMessage({
          type: 'result',
          response: {
            ok: true, status: 200, statusText: 'OK', headers: {}, bodyText: '{"success":true}',
          },
        })
      })
      port.postMessage({ type: 'pull', fileIndex: 0, sequence, maximumBytes: 1024 })
    },
  }
  const bridge = createBackendBinaryPreload({ ipcRenderer, MessageChannelImpl: MessageChannel })

  const result = await bridge.backendMultipartRequest({
    method: 'POST',
    path: '/api/eric/process',
    onProgress: (percentage) => progress.push(percentage),
    parts: [{
      kind: 'file', name: 'file', fileIndex: 0, filename: 'source.xlsx',
      contentType: 'application/octet-stream', size: 9, readChunk,
    }],
  })

  assert.equal(result.ok, true)
  assert.equal(readChunk.mock.callCount(), 2)
  assert.deepEqual(progress, [100])
  assert.equal(JSON.stringify(transferredMetadata).includes('readChunk'), false)
})

test('preload acknowledges each blob chunk and reconstructs the bounded response', async () => {
  const acknowledgements = []
  const ipcRenderer = {
    postMessage(channel, metadata, ports) {
      assert.equal(channel, 'backend:blob-request')
      assert.deepEqual(metadata, {
        method: 'GET',
        path: '/api/process-history/files/file-1/download',
        body: undefined,
        idleTimeoutMs: undefined,
      })
      const port = ports[0]
      port.start()
      port.on('message', (message) => {
        if (message.type !== 'ack') return
        acknowledgements.push(message.sequence)
        if (message.sequence === 0) {
          const second = new Uint8Array([3, 4]).buffer
          port.postMessage({ type: 'blob-chunk', sequence: 1, data: second }, [second])
          return
        }
        port.postMessage({
          type: 'result',
          response: {
            ok: true,
            status: 200,
            statusText: 'OK',
            headers: { 'content-type': 'application/octet-stream' },
            bodyText: '',
            byteLength: 4,
          },
        })
      })
      const first = new Uint8Array([1, 2]).buffer
      port.postMessage({ type: 'blob-chunk', sequence: 0, data: first }, [first])
    },
  }
  const bridge = createBackendBinaryPreload({ ipcRenderer, MessageChannelImpl: MessageChannel })

  const result = await bridge.backendBlobRequest({
    method: 'GET', path: '/api/process-history/files/file-1/download',
  })

  assert.deepEqual(acknowledgements, [0, 1])
  assert.deepEqual([...new Uint8Array(result.body)], [1, 2, 3, 4])
})

test('preload gives file downloads an opaque request id and forwards cancellation separately', async () => {
  let invokedRequest
  let resolveAbort
  const abortPromise = new Promise((resolve) => { resolveAbort = resolve })
  const sent = []
  const ipcRenderer = {
    postMessage() {},
    send(channel, requestId) {
      sent.push({ channel, requestId })
    },
    async invoke(channel, request) {
      assert.equal(channel, 'backend:file-download')
      invokedRequest = request
      resolveAbort()
      await Promise.resolve()
      return { ok: false, status: 0, errorCode: 'BACKEND_REQUEST_ABORTED' }
    },
  }
  const bridge = createBackendBinaryPreload({ ipcRenderer, MessageChannelImpl: MessageChannel })

  await bridge.backendFileDownload({
    method: 'POST',
    path: '/api/download-center/files/batch-download',
    body: { fileIds: [4, 9] },
    fallbackFilename: 'result.xlsx',
    abortPromise,
  })

  assert.match(invokedRequest.requestId, /^[A-Za-z0-9_-]{16,128}$/)
  assert.equal(invokedRequest.method, 'POST')
  assert.equal(invokedRequest.path, '/api/download-center/files/batch-download')
  assert.deepEqual(invokedRequest.body, { fileIds: [4, 9] })
  assert.equal(JSON.stringify(invokedRequest).includes('C:\\'), false)
  assert.deepEqual(sent, [{ channel: 'backend:cancel-request', requestId: invokedRequest.requestId }])
})
