const fs = require('node:fs')
const fsPromises = require('node:fs/promises')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { once } = require('node:events')
const { ReadableStream } = require('node:stream/web')

const { normalizeRemoteBackendBaseUrl } = require('./backend-json-transport')

const DEFAULT_UPLOAD_IDLE_TIMEOUT_MS = 60_000
const DEFAULT_PROCESSING_TIMEOUT_MS = 30 * 60_000
const DEFAULT_DOWNLOAD_IDLE_TIMEOUT_MS = 60_000
const MAX_MULTIPART_BYTES = 512 * 1024 * 1024
const MAX_MULTIPART_PARTS = 512
const MAX_MULTIPART_FIELD_BYTES = 64 * 1024
const MAX_UPLOAD_CHUNK_BYTES = 2 * 1024 * 1024
const MAX_BLOB_BYTES = 128 * 1024 * 1024
const MAX_ERROR_RESPONSE_BYTES = 256 * 1024
const MAX_JSON_RESPONSE_BYTES = 4 * 1024 * 1024
const EXPOSED_RESPONSE_HEADERS = [
  'content-type',
  'content-disposition',
  'content-length',
  'retry-after',
  'x-request-id',
]
const SAFE_DYNAMIC_SEGMENT = '[A-Za-z0-9][A-Za-z0-9._~%-]{0,191}'

const MULTIPART_ROUTE_PATTERNS = [
  /^\/api\/eric\/(?:process|reconcile)$/,
  /^\/api\/iplex\/dual-table-compare\/(?:inspect|process)$/,
  /^\/api\/delay-reports\/import\/inspect$/,
  /^\/api\/draft-packing-compare\/process$/,
  /^\/api\/shipping-pdf-reconciliation\/process$/,
  /^\/api\/jane\/process$/,
  /^\/api\/jane-(?:finished-goods-merge|bom-compare|bom-summary|outbound-compare)\/process$/,
  /^\/api\/jessca\/(?:process|tc-inv-template\/process|packing-goods-description-check\/process)$/,
  /^\/api\/excel-template-mapper\/(?:inspect|process|detect)$/,
  /^\/api\/jason\/(?:result-set-excel\/process|pdf-reorder\/(?:preview-invoice|preview-po|extract-numbers|process))$/,
  /^\/api\/tms-finance\/(?:internal-reconciliation|work-sales)\/process$/,
  /^\/api\/sophia-tina\/process$/,
  /^\/api\/oc-master-data\/(?:all-styles|factory-capacities)\/import$/,
  /^\/api\/oc-available\/release-orders\/import$/,
  /^\/api\/automation\/(?:templates|runs)$/,
  new RegExp(`^/api/automation/${SAFE_DYNAMIC_SEGMENT}/batches$`),
  /^\/api\/automation\/dispatch-automation\/pdf-summary\/(?:extract|confirm)$/,
  new RegExp(`^/api/automation/ticket-owner-statistics/scheduler/schedules/${SAFE_DYNAMIC_SEGMENT}/auxiliary-files/${SAFE_DYNAMIC_SEGMENT}$`),
  new RegExp(`^/api/agent/threads/${SAFE_DYNAMIC_SEGMENT}/messages$`),
]

const DOWNLOAD_ROUTE_PATTERNS = [
  /^\/api\/delay-reports\/export$/,
  /^\/api\/oc-available\/export$/,
  /^\/api\/oc-master-data\/(?:all-styles|factory-capacities)\/(?:template|export)$/,
  new RegExp(`^/api/process-history/files/${SAFE_DYNAMIC_SEGMENT}/download$`),
  new RegExp(`^/api/download-center/files/${SAFE_DYNAMIC_SEGMENT}/download$`),
  /^\/api\/download-center\/files\/batch-download$/,
  new RegExp(`^/api/automation/templates/${SAFE_DYNAMIC_SEGMENT}/download$`),
  new RegExp(`^/api/automation/run-files/${SAFE_DYNAMIC_SEGMENT}/download$`),
  new RegExp(`^/api/automation/runs/${SAFE_DYNAMIC_SEGMENT}/files/${SAFE_DYNAMIC_SEGMENT}/download$`),
  new RegExp(`^/api/automation/${SAFE_DYNAMIC_SEGMENT}/batches/${SAFE_DYNAMIC_SEGMENT}/source/download$`),
  new RegExp(`^/api/automation/ticket-owner-statistics/scheduler/jobs/${SAFE_DYNAMIC_SEGMENT}/files/${SAFE_DYNAMIC_SEGMENT}/download$`),
  new RegExp(`^/api/automation/dispatch-automation/pdf-summary/batches/${SAFE_DYNAMIC_SEGMENT}/source/download$`),
  new RegExp(`^/api/agent/artifacts/${SAFE_DYNAMIC_SEGMENT}/download$`),
  new RegExp(`^/api/jason/pdf-reorder/download/${SAFE_DYNAMIC_SEGMENT}$`),
  new RegExp(`^/api/(?:eric|jane|jane-bom-compare|jane-bom-summary|jane-outbound-compare|jane-finished-goods-merge|draft-packing-compare|excel-template-mapper|iplex/dual-table-compare|jessca|jessca/packing-goods-description-check|jason/result-set-excel|sophia-tina|shipping-pdf-reconciliation|tms-finance/internal-reconciliation|tms-finance/work-sales)/download/${SAFE_DYNAMIC_SEGMENT}$`),
  /^\/api\/system\/config\/po-auto-download\/template\/download$/,
  /^\/api\/system\/config\/(?:automation-helper|tos-desktop|tos-desktop-full)\/download$/,
  new RegExp(`^/api/system/config/(?:automation-helper|tos-desktop)/payload/${SAFE_DYNAMIC_SEGMENT}$`),
  new RegExp(`^/api/system/config/automation-modules/${SAFE_DYNAMIC_SEGMENT}(?:/versions/${SAFE_DYNAMIC_SEGMENT})?/download$`),
]

class BackendBinaryTransportError extends Error {
  constructor(code, message, options = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause })
    this.name = 'BackendBinaryTransportError'
    this.code = code
  }
}

function createBackendBinaryTransport({
  baseUrl,
  fetchImpl,
  isTrustedSender = () => true,
  getAuthorizationHeader = () => '',
  clearSession = () => undefined,
  getDownloadsDirectory,
}) {
  const normalizedBaseUrl = normalizeRemoteBackendBaseUrl(baseUrl)
  if (typeof fetchImpl !== 'function') throw new TypeError('fetchImpl must be a function')
  if (typeof isTrustedSender !== 'function') throw new TypeError('isTrustedSender must be a function')
  if (typeof getAuthorizationHeader !== 'function') {
    throw new TypeError('getAuthorizationHeader must be a function')
  }
  if (typeof clearSession !== 'function') throw new TypeError('clearSession must be a function')
  if (typeof getDownloadsDirectory !== 'function') {
    throw new TypeError('getDownloadsDirectory must be a function')
  }

  const activeFileDownloads = new Map()
  const activeDownloadTargetPaths = new Set()

  return {
    baseUrl: normalizedBaseUrl,
    cancel(requestId) {
      const normalizedRequestId = normalizeRequestId(requestId)
      const controller = activeFileDownloads.get(normalizedRequestId)
      if (!controller) return false
      abortWithTransportError(
        controller,
        new BackendBinaryTransportError('BACKEND_REQUEST_ABORTED', 'The backend request was canceled.'),
      )
      return true
    },
    async handleMultipart(event, request, port) {
      assertTrustedSender(event, port)
      assertMessagePort(port)
      try {
        const response = await executeMultipart(request, port)
        postPortMessage(port, { type: 'result', response })
      } catch (error) {
        postPortMessage(port, { type: 'result', response: serializeTransportError(error) })
      } finally {
        closePort(port)
      }
    },
    async handleBlob(event, request, port) {
      assertTrustedSender(event, port)
      assertMessagePort(port)
      try {
        const response = await executeBlob(request, port)
        postPortMessage(port, { type: 'result', response })
      } catch (error) {
        postPortMessage(port, { type: 'result', response: serializeTransportError(error) })
      } finally {
        closePort(port)
      }
    },
    async handleFileDownload(event, request, onProgress = () => undefined) {
      if (!isTrustedSender(event)) {
        throw new BackendBinaryTransportError(
          'BACKEND_IPC_SENDER_DENIED',
          'The backend request did not originate from the TOS main window.',
        )
      }
      const normalizedRequestId = normalizeRequestId(request && request.requestId)
      if (activeFileDownloads.has(normalizedRequestId)) {
        throw new BackendBinaryTransportError(
          'BACKEND_REQUEST_INVALID',
          'The backend download request identifier is already active.',
        )
      }
      const controller = new AbortController()
      activeFileDownloads.set(normalizedRequestId, controller)
      try {
        return await executeFileDownload(request, controller, onProgress)
      } finally {
        activeFileDownloads.delete(normalizedRequestId)
      }
    },
  }

  function assertTrustedSender(event, port) {
    if (isTrustedSender(event)) return
    if (port && typeof port.postMessage === 'function') {
      postPortMessage(port, {
        type: 'result',
        response: serializeTransportError(new BackendBinaryTransportError(
          'BACKEND_IPC_SENDER_DENIED',
          'The backend request did not originate from the TOS main window.',
        )),
      })
      closePort(port)
    }
    throw new BackendBinaryTransportError(
      'BACKEND_IPC_SENDER_DENIED',
      'The backend request did not originate from the TOS main window.',
    )
  }

  async function executeMultipart(request, port) {
    const normalized = normalizeMultipartRequest(request, normalizedBaseUrl)
    const controller = new AbortController()
    const inbox = createPortInbox(port, () => {
      abortWithTransportError(
        controller,
        new BackendBinaryTransportError('BACKEND_REQUEST_ABORTED', 'The backend request was canceled.'),
      )
    })
    let phaseError = null
    let phaseTimer = null

    const armPhaseTimeout = (timeoutMs, code, message) => {
      clearTimeout(phaseTimer)
      phaseTimer = setTimeout(() => {
        phaseError = new BackendBinaryTransportError(code, message)
        abortWithTransportError(controller, phaseError)
      }, timeoutMs)
    }
    const onUploadActivity = () => armPhaseTimeout(
      normalized.uploadIdleTimeoutMs,
      'BACKEND_UPLOAD_TIMEOUT',
      'The remote TOS backend upload timed out.',
    )
    const onUploadComplete = () => armPhaseTimeout(
      normalized.processingTimeoutMs,
      'BACKEND_PROCESSING_TIMEOUT',
      'The remote TOS backend processing timed out.',
    )

    onUploadActivity()
    const multipart = createMultipartBody(normalized, port, inbox, controller, {
      onUploadActivity,
      onUploadComplete,
    })
    try {
      const response = await fetchImpl(normalized.url, {
        method: 'POST',
        headers: buildAuthorizedHeaders({
          Accept: 'application/json',
          'Content-Type': `multipart/form-data; boundary=${multipart.boundary}`,
          'Content-Length': String(multipart.contentLength),
        }),
        body: createWebReadableStream(multipart.iterator),
        duplex: 'half',
        credentials: 'omit',
        redirect: 'error',
        signal: controller.signal,
      })

      if (response.status === 401) clearSession()
      return {
        ok: Boolean(response.ok),
        status: Number(response.status),
        statusText: String(response.statusText || ''),
        headers: selectResponseHeaders(response.headers),
        bodyText: await readLimitedResponseText(response, MAX_JSON_RESPONSE_BYTES, {
          signal: controller.signal,
        }),
      }
    } catch (error) {
      throw normalizeFetchError(error, phaseError, controller)
    } finally {
      clearTimeout(phaseTimer)
      inbox.close()
    }
  }

  async function executeBlob(request, port) {
    const normalized = normalizeDownloadRequest(request, normalizedBaseUrl, 'blob')
    const controller = new AbortController()
    const inbox = createPortInbox(port, () => {
      abortWithTransportError(
        controller,
        new BackendBinaryTransportError('BACKEND_REQUEST_ABORTED', 'The backend request was canceled.'),
      )
    })
    let idleError = null
    let idleTimer = null
    const armIdleTimeout = () => {
      clearTimeout(idleTimer)
      idleTimer = setTimeout(() => {
        idleError = new BackendBinaryTransportError(
          'BACKEND_DOWNLOAD_TIMEOUT',
          'The remote TOS backend download timed out.',
        )
        abortWithTransportError(controller, idleError)
      }, normalized.idleTimeoutMs)
    }

    armIdleTimeout()
    try {
      let response
      try {
        response = await fetchImpl(normalized.url, {
          method: normalized.method,
          headers: buildAuthorizedHeaders(normalized.body === undefined
            ? { Accept: '*/*' }
            : { Accept: '*/*', 'Content-Type': 'application/json' }),
          body: normalized.body,
          credentials: 'omit',
          redirect: 'error',
          signal: controller.signal,
        })
      } catch (error) {
        throw normalizeFetchError(error, idleError, controller)
      }

      if (response.status === 401) clearSession()
      if (!response.ok) {
        return {
          ok: false,
          status: Number(response.status),
          statusText: String(response.statusText || ''),
          headers: selectResponseHeaders(response.headers),
          bodyText: await readLimitedResponseText(response, MAX_ERROR_RESPONSE_BYTES, {
            signal: controller.signal,
            onActivity: armIdleTimeout,
          }),
        }
      }

      assertDownloadContentType(response.headers)
      const declaredLength = readDeclaredContentLength(response.headers)
      if (declaredLength > MAX_BLOB_BYTES) {
        throw new BackendBinaryTransportError(
          'BACKEND_RESPONSE_TOO_LARGE',
          'The backend file response exceeds the 128 MiB in-memory limit.',
        )
      }

      const reader = getResponseReader(response)
      let byteLength = 0
      let sequence = 0
      const htmlPayloadGuard = createHtmlPayloadGuard()
      try {
        while (true) {
          armIdleTimeout()
          const { done, value } = await readReaderChunkAbortably(reader, controller.signal)
          if (done) break
          armIdleTimeout()
          const chunk = toUint8Array(value)
          if (chunk.byteLength === 0) continue
          htmlPayloadGuard.inspect(chunk)
          byteLength += chunk.byteLength
          if (byteLength > MAX_BLOB_BYTES) {
            await reader.cancel().catch(() => undefined)
            throw new BackendBinaryTransportError(
              'BACKEND_RESPONSE_TOO_LARGE',
              'The backend file response exceeds the 128 MiB in-memory limit.',
            )
          }
          const transferable = copyToArrayBuffer(chunk)
          postPortMessage(port, {
            type: 'blob-chunk',
            sequence,
            data: transferable,
            loaded: byteLength,
            total: declaredLength >= 0 ? declaredLength : undefined,
          }, [transferable])
          const acknowledgement = await inbox.next(normalized.idleTimeoutMs, controller.signal)
          if (acknowledgement?.type !== 'ack' || acknowledgement.sequence !== sequence) {
            throw new BackendBinaryTransportError(
              'BACKEND_STREAM_PROTOCOL_ERROR',
              'The backend download stream acknowledgement was invalid.',
            )
          }
          sequence += 1
        }
      } finally {
        releaseReaderLock(reader)
      }
      if (byteLength === 0) {
        throw new BackendBinaryTransportError(
          'BACKEND_EMPTY_RESPONSE',
          'The backend returned an empty file response.',
        )
      }
      htmlPayloadGuard.finish()

      return {
        ok: true,
        status: Number(response.status),
        statusText: String(response.statusText || ''),
        headers: selectResponseHeaders(response.headers),
        bodyText: '',
        byteLength,
      }
    } catch (error) {
      throw normalizeFetchError(error, idleError, controller)
    } finally {
      clearTimeout(idleTimer)
      inbox.close()
    }
  }

  async function executeFileDownload(request, controller, onProgress) {
    const normalized = normalizeDownloadRequest(request, normalizedBaseUrl, 'file')
    let idleError = null
    let idleTimer = null
    const armIdleTimeout = () => {
      clearTimeout(idleTimer)
      idleTimer = setTimeout(() => {
        idleError = new BackendBinaryTransportError(
          'BACKEND_DOWNLOAD_TIMEOUT',
          'The remote TOS backend download timed out.',
        )
        abortWithTransportError(controller, idleError)
      }, normalized.idleTimeoutMs)
    }

    armIdleTimeout()
    let response
    try {
      response = await fetchImpl(normalized.url, {
        method: normalized.method,
        headers: buildAuthorizedHeaders(normalized.body === undefined
          ? { Accept: '*/*' }
          : { Accept: '*/*', 'Content-Type': 'application/json' }),
        body: normalized.body,
        credentials: 'omit',
        redirect: 'error',
        signal: controller.signal,
      })
    } catch (error) {
      clearTimeout(idleTimer)
      throw normalizeFetchError(error, idleError, controller)
    }

    if (response.status === 401) clearSession()
    if (!response.ok) {
      try {
        armIdleTimeout()
        return {
          ok: false,
          status: Number(response.status),
          statusText: String(response.statusText || ''),
          headers: selectResponseHeaders(response.headers),
          bodyText: await readLimitedResponseText(response, MAX_ERROR_RESPONSE_BYTES, {
            signal: controller.signal,
            onActivity: armIdleTimeout,
          }),
        }
      } catch (error) {
        throw normalizeFetchError(error, idleError, controller)
      } finally {
        clearTimeout(idleTimer)
      }
    }

    try {
      assertDownloadContentType(response.headers)
    } catch (error) {
      clearTimeout(idleTimer)
      throw error
    }
    const declaredLength = readDeclaredContentLength(response.headers)
    if (declaredLength === 0) {
      clearTimeout(idleTimer)
      throw new BackendBinaryTransportError(
        'BACKEND_EMPTY_RESPONSE',
        'The backend returned an empty file response.',
      )
    }

    const downloadsDirectory = await resolveDownloadsDirectory(getDownloadsDirectory())
    const contentDispositionFilename = readDownloadFilename(
      response.headers && response.headers.get('content-disposition'),
    )
    const filename = sanitizeDownloadFilename(
      contentDispositionFilename || normalized.fallbackFilename,
    )
    const targetPath = await findAvailableDownloadPath(
      downloadsDirectory,
      filename,
      activeDownloadTargetPaths,
    )
    try {
      const temporaryPath = path.join(downloadsDirectory, `.${path.basename(targetPath)}.${randomUUID()}.part`)
      const reader = getResponseReader(response)
      const output = fs.createWriteStream(temporaryPath, { flags: 'wx' })
      let byteLength = 0
      let completed = false
      let outputError = null
      const htmlPayloadGuard = createHtmlPayloadGuard()
      const onOutputError = () => {
        outputError ??= new BackendBinaryTransportError(
          'BACKEND_DOWNLOAD_WRITE_FAILED',
          'The backend file could not be saved to the desktop downloads directory.',
        )
        abortWithTransportError(controller, outputError)
      }
      output.on('error', onOutputError)

      try {
        await once(output, 'open')
        while (true) {
          armIdleTimeout()
          const { done, value } = await readReaderChunkAbortably(reader, controller.signal)
          if (outputError) throw outputError
          if (done) break
          armIdleTimeout()
          const chunk = toUint8Array(value)
          if (chunk.byteLength === 0) continue
          htmlPayloadGuard.inspect(chunk)
          byteLength += chunk.byteLength
          try {
            onProgress({
              loaded: byteLength,
              total: declaredLength >= 0 ? declaredLength : undefined,
              completed: 0,
            })
          } catch (_error) {
            // renderer 进度回调异常不能中止主进程文件落盘。
          }
          if (!output.write(Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength))) {
            await once(output, 'drain')
          }
        }
        if (byteLength === 0) {
          throw new BackendBinaryTransportError(
            'BACKEND_EMPTY_RESPONSE',
            'The backend returned an empty file response.',
          )
        }
        htmlPayloadGuard.finish()
        output.end()
        await once(output, 'finish')
        if (outputError) throw outputError
        await fsPromises.rename(temporaryPath, targetPath)
        completed = true
        try {
          onProgress({ loaded: byteLength, total: byteLength, completed: 1 })
        } catch (_error) {
          // renderer 进度回调异常不能改变已完成的下载结果。
        }
        return {
          ok: true,
          status: Number(response.status),
          statusText: String(response.statusText || ''),
          headers: selectResponseHeaders(response.headers),
          bodyText: '',
          filename: path.basename(targetPath),
          byteLength,
        }
      } catch (error) {
        output.destroy()
        throw normalizeFetchError(error, idleError, controller)
      } finally {
        clearTimeout(idleTimer)
        releaseReaderLock(reader)
        if (!completed) {
          if (!output.closed) {
            output.destroy()
            await once(output, 'close').catch(() => undefined)
          }
          await fsPromises.unlink(temporaryPath).catch(() => undefined)
        }
        output.removeListener('error', onOutputError)
      }
    } finally {
      activeDownloadTargetPaths.delete(downloadPathReservationKey(targetPath))
    }
  }

  function buildAuthorizedHeaders(headers) {
    const result = {
      ...headers,
      'X-TOS-Client': 'ELECTRON',
    }
    const authorizationHeader = String(getAuthorizationHeader() || '').trim()
    if (authorizationHeader) result.Authorization = authorizationHeader
    return result
  }
}

function normalizeMultipartRequest(request, baseUrl) {
  const route = normalizeBinaryRoute(request, baseUrl, 'multipart')
  const rawParts = Array.isArray(request.parts) ? request.parts : []
  if (rawParts.length === 0 || rawParts.length > MAX_MULTIPART_PARTS) {
    throw new BackendBinaryTransportError(
      'BACKEND_REQUEST_INVALID',
      'The multipart request must contain a bounded list of parts.',
    )
  }

  let totalFileBytes = 0
  const parts = rawParts.map((part, index) => {
    if (!part || typeof part !== 'object' || Array.isArray(part)) {
      throw new BackendBinaryTransportError('BACKEND_REQUEST_INVALID', 'A multipart part is invalid.')
    }
    const name = normalizeMultipartFieldName(part.name)
    if (part.kind === 'field') {
      const value = String(part.value ?? '')
      if (Buffer.byteLength(value, 'utf8') > MAX_MULTIPART_FIELD_BYTES) {
        throw new BackendBinaryTransportError(
          'BACKEND_REQUEST_TOO_LARGE',
          'A multipart text field is too large.',
        )
      }
      return { kind: 'field', name, value }
    }
    if (part.kind !== 'file') {
      throw new BackendBinaryTransportError('BACKEND_REQUEST_INVALID', 'A multipart part kind is invalid.')
    }
    const fileIndex = Number(part.fileIndex)
    const size = Number(part.size)
    if (!Number.isSafeInteger(fileIndex) || fileIndex < 0 || fileIndex !== indexOfFilePart(rawParts, index)) {
      throw new BackendBinaryTransportError(
        'BACKEND_REQUEST_INVALID',
        'Multipart file indexes must be contiguous and ordered.',
      )
    }
    if (!Number.isSafeInteger(size) || size < 0 || size > MAX_MULTIPART_BYTES) {
      throw new BackendBinaryTransportError('BACKEND_REQUEST_TOO_LARGE', 'A multipart file is too large.')
    }
    totalFileBytes += size
    if (totalFileBytes > MAX_MULTIPART_BYTES) {
      throw new BackendBinaryTransportError(
        'BACKEND_REQUEST_TOO_LARGE',
        'The multipart request is too large.',
      )
    }
    return {
      kind: 'file',
      name,
      fileIndex,
      filename: sanitizeUploadFilename(part.filename),
      contentType: normalizeContentType(part.contentType),
      size,
    }
  })

  return {
    ...route,
    parts,
    totalFileBytes,
    uploadIdleTimeoutMs: normalizeTimeout(
      request.uploadIdleTimeoutMs,
      DEFAULT_UPLOAD_IDLE_TIMEOUT_MS,
      DEFAULT_UPLOAD_IDLE_TIMEOUT_MS,
    ),
    processingTimeoutMs: normalizeTimeout(
      request.processingTimeoutMs,
      DEFAULT_PROCESSING_TIMEOUT_MS,
      DEFAULT_PROCESSING_TIMEOUT_MS,
    ),
  }
}

function normalizeDownloadRequest(request, baseUrl, operation) {
  const route = normalizeBinaryRoute(request, baseUrl, operation)
  let body
  if (request.body !== undefined) {
    if (route.method === 'GET') {
      throw new BackendBinaryTransportError(
        'BACKEND_REQUEST_INVALID',
        'GET backend download requests cannot have a body.',
      )
    }
    const normalizedBody = route.method === 'POST'
      && route.pathname === '/api/download-center/files/batch-download'
      ? normalizeBatchDownloadBody(request.body)
      : request.body
    try {
      body = JSON.stringify(normalizedBody)
    } catch (error) {
      throw new BackendBinaryTransportError(
        'BACKEND_REQUEST_INVALID',
        'The backend download request body must be JSON serializable.',
        { cause: error },
      )
    }
    if (Buffer.byteLength(body, 'utf8') > MAX_MULTIPART_FIELD_BYTES) {
      throw new BackendBinaryTransportError(
        'BACKEND_REQUEST_TOO_LARGE',
        'The backend download request body is too large.',
      )
    }
  }
  return {
    ...route,
    body,
    fallbackFilename: sanitizeDownloadFilename(request.fallbackFilename || 'TOS-download'),
    idleTimeoutMs: normalizeTimeout(
      request.idleTimeoutMs,
      DEFAULT_DOWNLOAD_IDLE_TIMEOUT_MS,
      DEFAULT_DOWNLOAD_IDLE_TIMEOUT_MS,
    ),
  }
}

function normalizeBinaryRoute(request, baseUrl, operation) {
  if (!request || typeof request !== 'object' || Array.isArray(request)) {
    throw new BackendBinaryTransportError('BACKEND_REQUEST_INVALID', 'Backend request must be an object.')
  }
  const method = String(request.method || (operation === 'multipart' ? 'POST' : 'GET')).trim().toUpperCase()
  const allowedMethod = operation === 'multipart'
    ? method === 'POST'
    : operation === 'file'
      ? method === 'GET' || method === 'POST'
      : method === 'GET'
  if (!allowedMethod) {
    throw new BackendBinaryTransportError(
      'BACKEND_METHOD_DENIED',
      'The backend binary request method is not allowed.',
    )
  }

  const rawPath = String(request.path || '').trim()
  if (
    rawPath.length === 0
    || rawPath.length > 8192
    || !rawPath.startsWith('/api/')
    || rawPath.startsWith('//')
    || rawPath.includes('\\')
    || rawPath.includes('#')
    || /(?:^|\/)\.{1,2}(?:\/|$|\?)/.test(rawPath)
    || /%(?:2f|5c|2e|00|0[0-9a-f]|1[0-9a-f]|7f)/i.test(rawPath)
  ) {
    throw new BackendBinaryTransportError(
      'BACKEND_PATH_DENIED',
      'The backend binary request path is not allowed.',
    )
  }

  let requestUrl
  try {
    requestUrl = new URL(rawPath, 'https://tos-backend-request.invalid')
  } catch (error) {
    throw new BackendBinaryTransportError(
      'BACKEND_PATH_DENIED',
      'The backend binary request path is invalid.',
      { cause: error },
    )
  }
  for (const name of requestUrl.searchParams.keys()) {
    if (isCredentialQueryParameter(name)) {
      throw new BackendBinaryTransportError(
        'BACKEND_CREDENTIALS_DENIED',
        'Backend binary request credentials are not allowed in the URL.',
      )
    }
  }
  const routePatterns = operation === 'multipart' ? MULTIPART_ROUTE_PATTERNS : DOWNLOAD_ROUTE_PATTERNS
  if (!routePatterns.some((pattern) => pattern.test(requestUrl.pathname))) {
    throw new BackendBinaryTransportError(
      'BACKEND_PATH_DENIED',
      'The backend binary request route is not registered.',
    )
  }
  if (
    requestUrl.pathname === '/api/download-center/files/batch-download'
    && (operation !== 'file' || method !== 'POST')
  ) {
    throw new BackendBinaryTransportError(
      'BACKEND_METHOD_DENIED',
      'The backend batch download route requires the direct file download channel.',
    )
  }
  if (requestUrl.pathname === '/api/download-center/files/batch-download') {
    const queryEntries = [...requestUrl.searchParams.entries()]
    if (
      queryEntries.length > 1
      || (queryEntries.length === 1
        && (queryEntries[0][0] !== 'admin' || queryEntries[0][1] !== 'true'))
    ) {
      throw new BackendBinaryTransportError(
        'BACKEND_PATH_DENIED',
        'The backend batch download query is not allowed.',
      )
    }
  }
  if (
    operation === 'file'
    && method === 'POST'
    && requestUrl.pathname !== '/api/download-center/files/batch-download'
  ) {
    throw new BackendBinaryTransportError(
      'BACKEND_METHOD_DENIED',
      'The backend binary request method is not allowed for this route.',
    )
  }

  const normalizedBaseUrl = normalizeRemoteBackendBaseUrl(baseUrl)
  return {
    method,
    pathname: requestUrl.pathname,
    url: new URL(`${normalizedBaseUrl}${requestUrl.pathname}${requestUrl.search}`).toString(),
  }
}

function normalizeBatchDownloadBody(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new BackendBinaryTransportError(
      'BACKEND_REQUEST_INVALID',
      'The batch download request body is invalid.',
    )
  }
  const keys = Object.keys(value)
  if (keys.length !== 1 || keys[0] !== 'fileIds' || !Array.isArray(value.fileIds)) {
    throw new BackendBinaryTransportError(
      'BACKEND_REQUEST_INVALID',
      'The batch download request body is invalid.',
    )
  }
  const fileIds = [...new Set(value.fileIds)]
  if (
    fileIds.length === 0
    || fileIds.length > 1000
    || fileIds.some((fileId) => !Number.isSafeInteger(fileId) || fileId <= 0)
  ) {
    throw new BackendBinaryTransportError(
      'BACKEND_REQUEST_INVALID',
      'The batch download file identifiers are invalid.',
    )
  }
  return { fileIds }
}

function createMultipartBody(request, port, inbox, controller, callbacks) {
  const boundary = `----TOSDesktop${randomUUID().replace(/-/g, '')}`
  const operations = []
  let contentLength = 0
  for (const part of request.parts) {
    if (part.kind === 'field') {
      const payload = Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${part.name}"\r\n\r\n${part.value}\r\n`,
        'utf8',
      )
      operations.push({ kind: 'buffer', payload })
      contentLength += payload.byteLength
      continue
    }
    const header = Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="${part.name}"; filename="${part.filename}"\r\nContent-Type: ${part.contentType}\r\n\r\n`,
      'utf8',
    )
    const trailer = Buffer.from('\r\n', 'utf8')
    operations.push({ kind: 'buffer', payload: header })
    operations.push({ kind: 'file', part })
    operations.push({ kind: 'buffer', payload: trailer })
    contentLength += header.byteLength + part.size + trailer.byteLength
  }
  const closing = Buffer.from(`--${boundary}--\r\n`, 'utf8')
  operations.push({ kind: 'buffer', payload: closing })
  contentLength += closing.byteLength

  return {
    boundary,
    contentLength,
    iterator: generate(),
  }

  async function* generate() {
    let uploadedBytes = 0
    let sequence = 0
    for (const operation of operations) {
      if (operation.kind === 'buffer') {
        yield operation.payload
        continue
      }
      const { part } = operation
      let fileBytes = 0
      while (true) {
        callbacks.onUploadActivity()
        postPortMessage(port, {
          type: 'pull',
          fileIndex: part.fileIndex,
          sequence,
          maximumBytes: MAX_UPLOAD_CHUNK_BYTES,
        })
        const message = await inbox.next(request.uploadIdleTimeoutMs, controller.signal)
        if (message?.type === 'source-error') {
          throw new BackendBinaryTransportError(
            'BACKEND_UPLOAD_SOURCE_FAILED',
            'The renderer could not read an upload file.',
          )
        }
        if (message?.type !== 'chunk'
            || message.fileIndex !== part.fileIndex
            || message.sequence !== sequence) {
          throw new BackendBinaryTransportError(
            'BACKEND_STREAM_PROTOCOL_ERROR',
            'The backend upload stream chunk was invalid.',
          )
        }
        if (message.done === true) break
        const chunk = toUint8Array(message.data)
        if (chunk.byteLength === 0 || chunk.byteLength > MAX_UPLOAD_CHUNK_BYTES) {
          throw new BackendBinaryTransportError(
            'BACKEND_STREAM_PROTOCOL_ERROR',
            'The backend upload stream chunk size was invalid.',
          )
        }
        fileBytes += chunk.byteLength
        uploadedBytes += chunk.byteLength
        if (fileBytes > part.size || uploadedBytes > request.totalFileBytes) {
          throw new BackendBinaryTransportError(
            'BACKEND_REQUEST_TOO_LARGE',
            'The multipart stream exceeded its declared size.',
          )
        }
        sequence += 1
        callbacks.onUploadActivity()
        yield Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength)
        postPortMessage(port, {
          type: 'upload-progress',
          loaded: uploadedBytes,
          total: request.totalFileBytes,
        })
      }
      if (fileBytes !== part.size) {
        throw new BackendBinaryTransportError(
          'BACKEND_STREAM_PROTOCOL_ERROR',
          'The multipart stream size did not match its declaration.',
        )
      }
    }
    callbacks.onUploadComplete()
  }
}

function createWebReadableStream(iterable) {
  const iterator = iterable[Symbol.asyncIterator]()
  return new ReadableStream({
    async pull(streamController) {
      try {
        const { done, value } = await iterator.next()
        if (done) {
          streamController.close()
          return
        }
        streamController.enqueue(toUint8Array(value))
      } catch (error) {
        streamController.error(error)
      }
    },
    async cancel(reason) {
      await iterator.return?.(reason)
    },
  })
}

function createPortInbox(port, onCancel) {
  const queued = []
  const waiters = []
  let closed = false
  let closeError = null
  const onMessage = (event) => {
    const message = normalizePortMessage(event)
    if (message?.type === 'cancel') {
      onCancel()
      return
    }
    const waiter = waiters.shift()
    if (waiter) {
      waiter.resolve(message)
    } else {
      queued.push(message)
    }
  }
  const onClose = () => {
    closed = true
    closeError = new BackendBinaryTransportError(
      'BACKEND_STREAM_CLOSED',
      'The backend binary stream was closed before completion.',
    )
    while (waiters.length > 0) waiters.shift().reject(closeError)
  }
  port.on('message', onMessage)
  if (typeof port.on === 'function') port.on('close', onClose)
  if (typeof port.start === 'function') port.start()

  return {
    next(timeoutMs, signal) {
      if (queued.length > 0) return Promise.resolve(queued.shift())
      if (closed) return Promise.reject(closeError)
      return new Promise((resolve, reject) => {
        let timeoutId
        const onAbort = () => finishReject(readAbortReason(signal))
        const waiter = {
          resolve: (value) => finishResolve(value),
          reject: (error) => finishReject(error),
        }
        const removeWaiter = () => {
          const index = waiters.indexOf(waiter)
          if (index >= 0) waiters.splice(index, 1)
        }
        const cleanup = () => {
          clearTimeout(timeoutId)
          signal?.removeEventListener('abort', onAbort)
          removeWaiter()
        }
        const finishResolve = (value) => {
          cleanup()
          resolve(value)
        }
        const finishReject = (error) => {
          cleanup()
          reject(error)
        }
        if (signal?.aborted) {
          finishReject(readAbortReason(signal))
          return
        }
        waiters.push(waiter)
        signal?.addEventListener('abort', onAbort, { once: true })
        timeoutId = setTimeout(() => finishReject(new BackendBinaryTransportError(
          'BACKEND_STREAM_TIMEOUT',
          'The backend binary stream timed out.',
        )), timeoutMs)
      })
    },
    close() {
      if (typeof port.removeListener === 'function') {
        port.removeListener('message', onMessage)
        port.removeListener('close', onClose)
      }
      closed = true
      while (waiters.length > 0) {
        waiters.shift().reject(new BackendBinaryTransportError(
          'BACKEND_STREAM_CLOSED',
          'The backend binary stream was closed before completion.',
        ))
      }
    },
  }
}

async function readLimitedResponseText(response, maximumBytes, options = {}) {
  const declaredLength = readDeclaredContentLength(response.headers)
  if (declaredLength > maximumBytes) {
    throw new BackendBinaryTransportError('BACKEND_RESPONSE_TOO_LARGE', 'Backend response is too large.')
  }
  if (!response.body || typeof response.body.getReader !== 'function') {
    options.onActivity?.()
    const text = await waitForPromiseAbortably(response.text(), options.signal)
    options.onActivity?.()
    if (Buffer.byteLength(text, 'utf8') > maximumBytes) {
      throw new BackendBinaryTransportError('BACKEND_RESPONSE_TOO_LARGE', 'Backend response is too large.')
    }
    return text
  }
  const reader = response.body.getReader()
  const chunks = []
  let byteLength = 0
  try {
    while (true) {
      options.onActivity?.()
      const { done, value } = await readReaderChunkAbortably(reader, options.signal)
      if (done) break
      options.onActivity?.()
      const chunk = toUint8Array(value)
      byteLength += chunk.byteLength
      if (byteLength > maximumBytes) {
        await reader.cancel().catch(() => undefined)
        throw new BackendBinaryTransportError('BACKEND_RESPONSE_TOO_LARGE', 'Backend response is too large.')
      }
      chunks.push(chunk)
    }
  } finally {
    releaseReaderLock(reader)
  }
  return new TextDecoder().decode(concatenateChunks(chunks, byteLength))
}

function readReaderChunkAbortably(reader, signal) {
  return waitForPromiseAbortably(reader.read(), signal, () => {
    void Promise.resolve(reader.cancel()).catch(() => undefined)
  })
}

function waitForPromiseAbortably(promise, signal, onAbort = () => undefined) {
  const normalizedPromise = Promise.resolve(promise)
  if (!signal) return normalizedPromise
  if (signal.aborted) {
    try {
      onAbort()
    } catch (_error) {
      // 取消流失败不应覆盖已确定的中止原因。
    }
    void normalizedPromise.catch(() => undefined)
    return Promise.reject(readAbortReason(signal))
  }

  return new Promise((resolve, reject) => {
    let settled = false
    const cleanup = () => signal.removeEventListener('abort', handleAbort)
    const finishResolve = (value) => {
      if (settled) return
      settled = true
      cleanup()
      resolve(value)
    }
    const finishReject = (error) => {
      if (settled) return
      settled = true
      cleanup()
      reject(error)
    }
    const handleAbort = () => {
      try {
        onAbort()
      } catch (_error) {
        // 中止时释放响应流失败不应覆盖原始取消或超时原因。
      }
      finishReject(readAbortReason(signal))
    }

    signal.addEventListener('abort', handleAbort, { once: true })
    normalizedPromise.then(finishResolve, finishReject)
  })
}

function releaseReaderLock(reader) {
  try {
    reader.releaseLock()
  } catch (_error) {
    // 中止后底层 read 可能仍在收尾，此时无需因释放锁失败覆盖业务错误。
  }
}

function getResponseReader(response) {
  if (response.body && typeof response.body.getReader === 'function') {
    return response.body.getReader()
  }
  let consumed = false
  return {
    async read() {
      if (consumed) return { done: true, value: undefined }
      consumed = true
      return { done: false, value: new Uint8Array(await response.arrayBuffer()) }
    },
    async cancel() {},
    releaseLock() {},
  }
}

function normalizeFetchError(error, phaseError, controller) {
  if (error instanceof BackendBinaryTransportError) return error
  if (phaseError instanceof BackendBinaryTransportError) return phaseError
  if (controller.signal.aborted) return readAbortReason(controller.signal)
  return new BackendBinaryTransportError(
    'BACKEND_API_UNAVAILABLE',
    'The remote TOS backend is unavailable.',
    { cause: error },
  )
}

function abortWithTransportError(controller, error) {
  if (!controller.signal.aborted) controller.abort(error)
}

function readAbortReason(signal) {
  return signal?.reason instanceof BackendBinaryTransportError
    ? signal.reason
    : new BackendBinaryTransportError('BACKEND_REQUEST_ABORTED', 'The backend request was canceled.')
}

function assertMessagePort(port) {
  if (!port || typeof port.postMessage !== 'function' || typeof port.on !== 'function') {
    throw new BackendBinaryTransportError(
      'BACKEND_STREAM_PROTOCOL_ERROR',
      'The backend binary request is missing its message port.',
    )
  }
}

function postPortMessage(port, message, transfer = undefined) {
  if (transfer && transfer.length > 0) {
    port.postMessage(message, transfer)
  } else {
    port.postMessage(message)
  }
}

function closePort(port) {
  try {
    if (typeof port.close === 'function') port.close()
  } catch (_error) {
    // MessagePort 已由 renderer 关闭时无需再次处理。
  }
}

function normalizePortMessage(event) {
  if (event && typeof event === 'object' && [
    'ack',
    'cancel',
    'chunk',
    'source-error',
  ].includes(event.type)) return event
  return event && typeof event === 'object' ? event.data : undefined
}

function serializeTransportError(error) {
  return {
    ok: false,
    status: 0,
    statusText: '',
    headers: {},
    bodyText: '',
    errorCode: error && typeof error.code === 'string'
      ? error.code
      : 'BACKEND_BINARY_TRANSPORT_FAILED',
    message: error instanceof Error
      ? error.message
      : 'Remote TOS backend binary request failed.',
  }
}

function selectResponseHeaders(headers) {
  const selected = {}
  for (const name of EXPOSED_RESPONSE_HEADERS) {
    const value = headers && typeof headers.get === 'function' ? headers.get(name) : null
    if (value) selected[name] = String(value)
  }
  return selected
}

function readDeclaredContentLength(headers) {
  const rawValue = headers && typeof headers.get === 'function' ? headers.get('content-length') : null
  if (rawValue === null || String(rawValue).trim() === '') return -1
  const value = Number(rawValue)
  return Number.isFinite(value) && value >= 0 ? value : -1
}

function assertDownloadContentType(headers) {
  const contentType = String(
    headers && typeof headers.get === 'function' ? headers.get('content-type') || '' : '',
  ).toLowerCase()
  if (contentType.includes('text/html') || contentType.includes('application/xhtml+xml')) {
    throw new BackendBinaryTransportError(
      'BACKEND_UNEXPECTED_HTML',
      'The backend returned an HTML page instead of a file.',
    )
  }
}

function assertNotHtmlPayload(bytes, { final = false } = {}) {
  const { preview, pendingComment } = normalizeHtmlPayloadPreview(bytes)
  if (final && pendingComment) {
    throw new BackendBinaryTransportError(
      'BACKEND_UNEXPECTED_HTML',
      'The backend returned an HTML page instead of a file.',
    )
  }
  if (HTML_PAYLOAD_PREFIXES.some((prefix) => preview.startsWith(prefix))) {
    throw new BackendBinaryTransportError(
      'BACKEND_UNEXPECTED_HTML',
      'The backend returned an HTML page instead of a file.',
    )
  }
}

const HTML_PAYLOAD_PREFIXES = [
  '<!doctype html',
  '<html',
  '<head',
  '<body',
  '<form',
  '<script',
  '<meta',
  '<title',
]

function createHtmlPayloadGuard() {
  let prefixBytes = new Uint8Array(0)
  let decided = false
  return {
    inspect(bytes) {
      if (decided) return
      const remaining = 512 - prefixBytes.byteLength
      if (remaining > 0) {
        const addition = bytes.subarray(0, remaining)
        const combined = new Uint8Array(prefixBytes.byteLength + addition.byteLength)
        combined.set(prefixBytes)
        combined.set(addition, prefixBytes.byteLength)
        prefixBytes = combined
      }
      assertNotHtmlPayload(prefixBytes)
      const { preview, pendingComment } = normalizeHtmlPayloadPreview(prefixBytes)
      const canStillBecomeHtml = pendingComment
        || !preview
        || HTML_PAYLOAD_PREFIXES.some((prefix) => prefix.startsWith(preview))
      if (!canStillBecomeHtml || prefixBytes.byteLength >= 512) decided = true
    },
    finish() {
      assertNotHtmlPayload(prefixBytes, { final: true })
    },
  }
}

function normalizeHtmlPayloadPreview(bytes) {
  let preview = normalizePayloadPreview(bytes)
  while (preview.startsWith('<!--')) {
    const commentEnd = preview.indexOf('-->')
    if (commentEnd < 0) return { preview: '', pendingComment: true }
    preview = preview.slice(commentEnd + 3).trimStart()
  }
  return { preview, pendingComment: false }
}

function normalizePayloadPreview(bytes) {
  return new TextDecoder().decode(bytes.subarray(0, Math.min(bytes.byteLength, 512)))
    .replace(/^\uFEFF/, '')
    .trimStart()
    .toLowerCase()
}

function normalizeMultipartFieldName(value) {
  const normalized = String(value || '').trim()
  if (!/^[A-Za-z0-9_.\[\]-]{1,128}$/.test(normalized)) {
    throw new BackendBinaryTransportError(
      'BACKEND_REQUEST_INVALID',
      'A multipart field name is invalid.',
    )
  }
  return normalized
}

function sanitizeUploadFilename(value) {
  const basename = path.posix.basename(path.win32.basename(String(value || 'upload')))
  const normalized = basename
    .replace(/[\u0000-\u001f\u007f"\\/]/g, '_')
    .trim()
    .slice(0, 220)
  return normalized || 'upload'
}

function sanitizeDownloadFilename(value) {
  const basename = path.posix.basename(path.win32.basename(String(value || 'TOS-download')))
  let normalized = basename
    .replace(/[\u0000-\u001f\u007f<>:"/\\|?*]/g, '_')
    .replace(/[. ]+$/g, '')
    .trim()
    .slice(0, 180)
  if (!normalized) normalized = 'TOS-download'
  if (/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(normalized)) {
    normalized = `_${normalized}`
  }
  return normalized
}

function normalizeContentType(value) {
  const normalized = String(value || 'application/octet-stream').trim().toLowerCase()
  return /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/.test(normalized)
    ? normalized
    : 'application/octet-stream'
}

function normalizeTimeout(value, fallback, maximum) {
  const candidate = Number(value)
  return Number.isFinite(candidate)
    ? Math.min(Math.max(Math.trunc(candidate), 1), maximum)
    : fallback
}

function normalizeRequestId(value) {
  const normalized = String(value || '').trim()
  if (!/^[A-Za-z0-9_-]{16,128}$/.test(normalized)) {
    throw new BackendBinaryTransportError(
      'BACKEND_REQUEST_INVALID',
      'The backend binary request identifier is invalid.',
    )
  }
  return normalized
}

function isCredentialQueryParameter(value) {
  const normalized = String(value || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
  return normalized === 'auth'
    || normalized === 'authorization'
    || normalized === 'bearer'
    || normalized === 'cookie'
    || normalized.endsWith('credential')
    || normalized.endsWith('credentials')
    || normalized === 'jwt'
    || normalized === 'password'
    || normalized === 'passwd'
    || normalized === 'pwd'
    || normalized === 'session'
    || normalized === 'sessionid'
    || normalized === 'sig'
    || normalized === 'sign'
    || normalized.endsWith('apikey')
    || normalized.endsWith('secret')
    || normalized.endsWith('signature')
    || normalized.endsWith('token')
}

function indexOfFilePart(parts, currentIndex) {
  let fileIndex = -1
  for (let index = 0; index <= currentIndex; index += 1) {
    if (parts[index] && parts[index].kind === 'file') fileIndex += 1
  }
  return fileIndex
}

function toUint8Array(value) {
  if (value instanceof Uint8Array) return value
  if (value instanceof ArrayBuffer) return new Uint8Array(value)
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
  }
  throw new BackendBinaryTransportError(
    'BACKEND_STREAM_PROTOCOL_ERROR',
    'The backend binary stream did not contain bytes.',
  )
}

function copyToArrayBuffer(bytes) {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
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

function readDownloadFilename(contentDisposition) {
  const header = String(contentDisposition || '')
  const encodedMatch = /filename\*=UTF-8''([^;]+)/i.exec(header)
  if (encodedMatch?.[1]) {
    try {
      return decodeURIComponent(encodedMatch[1].trim().replace(/^"|"$/g, ''))
    } catch (_error) {
      return encodedMatch[1].trim().replace(/^"|"$/g, '')
    }
  }
  const quotedMatch = /filename="([^"]+)"/i.exec(header)
  if (quotedMatch?.[1]) return quotedMatch[1].trim()
  const plainMatch = /filename=([^;]+)/i.exec(header)
  return plainMatch?.[1]?.trim().replace(/^"|"$/g, '') || ''
}

async function resolveDownloadsDirectory(value) {
  const directory = path.resolve(String(value || ''))
  if (!path.isAbsolute(directory)) {
    throw new BackendBinaryTransportError(
      'BACKEND_DOWNLOAD_DIRECTORY_INVALID',
      'The desktop downloads directory is unavailable.',
    )
  }
  const stats = await fsPromises.stat(directory).catch(() => null)
  if (!stats || !stats.isDirectory()) {
    throw new BackendBinaryTransportError(
      'BACKEND_DOWNLOAD_DIRECTORY_INVALID',
      'The desktop downloads directory is unavailable.',
    )
  }
  return directory
}

async function findAvailableDownloadPath(directory, filename, reservedPaths = new Set()) {
  const extension = path.extname(filename)
  const basename = extension ? filename.slice(0, -extension.length) : filename
  for (let suffix = 0; suffix < 10_000; suffix += 1) {
    const candidateName = suffix === 0 ? filename : `${basename} (${suffix})${extension}`
    const candidatePath = path.resolve(directory, candidateName)
    if (path.dirname(candidatePath) !== directory) {
      throw new BackendBinaryTransportError(
        'BACKEND_DOWNLOAD_PATH_INVALID',
        'The backend download filename is invalid.',
      )
    }
    const reservationKey = downloadPathReservationKey(candidatePath)
    if (reservedPaths.has(reservationKey)) continue
    try {
      await fsPromises.access(candidatePath)
    } catch (error) {
      if (error && error.code === 'ENOENT' && !reservedPaths.has(reservationKey)) {
        reservedPaths.add(reservationKey)
        return candidatePath
      }
      if (error && error.code === 'ENOENT') continue
      throw error
    }
  }
  throw new BackendBinaryTransportError(
    'BACKEND_DOWNLOAD_CONFLICT',
    'Too many files with the same name exist in Downloads.',
  )
}

function downloadPathReservationKey(value) {
  const resolvedPath = path.resolve(String(value || ''))
  return process.platform === 'win32' ? resolvedPath.toLowerCase() : resolvedPath
}

module.exports = {
  BackendBinaryTransportError,
  DOWNLOAD_ROUTE_PATTERNS,
  MAX_BLOB_BYTES,
  MULTIPART_ROUTE_PATTERNS,
  createBackendBinaryTransport,
  normalizeBinaryRoute,
  normalizeMultipartRequest,
  sanitizeDownloadFilename,
}
