import assert from 'node:assert/strict'
import http from 'node:http'
import test from 'node:test'

import {
  CLOUDREVE_ENTRY_COOKIE,
  createCloudreveProxyServer,
  createCloudreveEntryToken,
  isCloudreveSignedFileContentRequest,
  isCloudreveServiceWorkerPath,
  isCloudreveEntryTokenValid,
  rewriteCloudreveLocation,
  rewriteCloudreveRequestPath,
} from './cloudreve-local-proxy.mjs'

const ENTRY_SECRET = 'entry-secret-that-is-at-least-32-characters'

test('strips the public Cloudreve prefix while preserving the query string', () => {
  assert.equal(rewriteCloudreveRequestPath('/tos/cloudreve/'), '/')
  assert.equal(
    rewriteCloudreveRequestPath('/tos/cloudreve/api/v4/site/ping?source=tos'),
    '/api/v4/site/ping?source=tos',
  )
})

test('passes built-in static paths through and rejects unrelated paths', () => {
  assert.equal(rewriteCloudreveRequestPath('/static/icon.svg'), '/static/icon.svg')
  assert.equal(rewriteCloudreveRequestPath('/api/v4/site/ping'), null)
})

test('recognizes only signed read-only file content requests at the origin root', () => {
  const signedPath = '/api/v4/file/content/9xIv/0/thumb.png.jpg?sign=signature%3A1786501177'
  assert.equal(isCloudreveSignedFileContentRequest('GET', signedPath), true)
  assert.equal(isCloudreveSignedFileContentRequest('HEAD', signedPath), true)
  assert.equal(isCloudreveSignedFileContentRequest('POST', signedPath), false)
  assert.equal(isCloudreveSignedFileContentRequest('GET', '/api/v4/file/content/9xIv/0/thumb.png.jpg'), false)
  assert.equal(isCloudreveSignedFileContentRequest('GET', '/api/v4/site/ping?sign=value'), false)
})

test('proxies bare signed thumbnail URLs but keeps unrelated bare APIs closed', async () => {
  const upstreamRequests = []
  const upstream = http.createServer((request, response) => {
    upstreamRequests.push({ method: request.method, url: request.url })
    response.writeHead(200, { 'content-type': 'image/jpeg' })
    response.end('thumbnail-bytes')
  })
  await new Promise((resolve, reject) => {
    upstream.once('error', reject)
    upstream.listen(0, '127.0.0.1', resolve)
  })

  const proxy = createCloudreveProxyServer({
    entrySecret: ENTRY_SECRET,
    upstreamHost: '127.0.0.1',
    upstreamPort: upstream.address().port,
  })
  await new Promise((resolve, reject) => {
    proxy.once('error', reject)
    proxy.listen(0, '127.0.0.1', resolve)
  })

  try {
    const { port } = proxy.address()
    const thumbnailPath = '/api/v4/file/content/9xIv/0/thumb.png.jpg?sign=signature%3A1786501177'
    const thumbnailResponse = await fetch(`http://127.0.0.1:${port}${thumbnailPath}`)
    assert.equal(thumbnailResponse.status, 200)
    assert.equal(await thumbnailResponse.text(), 'thumbnail-bytes')

    const unrelatedResponse = await fetch(`http://127.0.0.1:${port}/api/v4/site/ping`)
    assert.equal(unrelatedResponse.status, 404)
    assert.deepEqual(upstreamRequests, [{ method: 'GET', url: thumbnailPath }])
  } finally {
    await new Promise(resolve => proxy.close(resolve))
    await new Promise(resolve => upstream.close(resolve))
  }
})

test('keeps only the read-only Cloudreve site ping public for release health probes', async () => {
  const upstreamRequests = []
  const upstream = http.createServer((request, response) => {
    upstreamRequests.push({ method: request.method, url: request.url })
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ code: 0, data: '4.18.0' }))
  })
  await new Promise((resolve, reject) => {
    upstream.once('error', reject)
    upstream.listen(0, '127.0.0.1', resolve)
  })

  const proxy = createCloudreveProxyServer({
    entrySecret: ENTRY_SECRET,
    upstreamHost: '127.0.0.1',
    upstreamPort: upstream.address().port,
  })
  await new Promise((resolve, reject) => {
    proxy.once('error', reject)
    proxy.listen(0, '127.0.0.1', resolve)
  })

  try {
    const url = `http://127.0.0.1:${proxy.address().port}/tos/cloudreve/api/v4/site/ping`
    const response = await fetch(url)
    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), { code: 0, data: '4.18.0' })

    const postResponse = await fetch(url, { method: 'POST' })
    assert.equal(postResponse.status, 401)
    assert.deepEqual(upstreamRequests, [{ method: 'GET', url: '/api/v4/site/ping' }])
  } finally {
    await new Promise(resolve => proxy.close(resolve))
    await new Promise(resolve => upstream.close(resolve))
  }
})

test('does not forward the TOS identity session cookie to Cloudreve upstream', async () => {
  let upstreamCookie = ''
  let upstreamHeaders = {}
  const upstream = http.createServer((request, response) => {
    upstreamCookie = request.headers.cookie ?? ''
    upstreamHeaders = request.headers
    response.writeHead(200, { 'content-type': 'text/plain' })
    response.end('ok')
  })
  await new Promise((resolve, reject) => {
    upstream.once('error', reject)
    upstream.listen(0, '127.0.0.1', resolve)
  })

  const proxy = createCloudreveProxyServer({
    entrySecret: ENTRY_SECRET,
    upstreamHost: '127.0.0.1',
    upstreamPort: upstream.address().port,
  })
  await new Promise((resolve, reject) => {
    proxy.once('error', reject)
    proxy.listen(0, '127.0.0.1', resolve)
  })

  try {
    const entryToken = createCloudreveEntryToken(ENTRY_SECRET)
    const response = await fetch(`http://127.0.0.1:${proxy.address().port}/tos/cloudreve/static/app.js`, {
      headers: {
        cookie: `__Host-TOS_SESSION=identity-secret; ${CLOUDREVE_ENTRY_COOKIE}=${entryToken}; cloudreve-session=cloud-secret`,
        'X-TOS-Managed-Identity-Sync': '1',
        'X-TOS-Cloud-Sso-Secret': 'spoofed-browser-secret',
      },
    })
    assert.equal(response.status, 200)
    assert.doesNotMatch(upstreamCookie, /(?:^|;\s*)__Host-TOS_SESSION=/)
    assert.match(upstreamCookie, /TOS_CLOUDREVE_ENTRY=/)
    assert.match(upstreamCookie, /cloudreve-session=cloud-secret/)
    assert.equal(upstreamHeaders['x-tos-managed-identity-sync'], undefined)
    assert.equal(upstreamHeaders['x-tos-cloud-sso-secret'], undefined)
  } finally {
    await new Promise(resolve => proxy.close(resolve))
    await new Promise(resolve => upstream.close(resolve))
  }
})

test('prefixes relative upstream redirects once', () => {
  assert.equal(rewriteCloudreveLocation('/login'), '/tos/cloudreve/login')
  assert.equal(rewriteCloudreveLocation('/tos/cloudreve/login'), '/tos/cloudreve/login')
  assert.equal(rewriteCloudreveLocation('https://example.test/login'), 'https://example.test/login')
})

test('recognizes only Cloudreve service worker entry points', () => {
  assert.equal(isCloudreveServiceWorkerPath('/tos/cloudreve/sw.js'), true)
  assert.equal(isCloudreveServiceWorkerPath('/tos/cloudreve/service-worker.js'), true)
  assert.equal(isCloudreveServiceWorkerPath('/tos/cloudreve/static/sw.js'), false)
  assert.equal(isCloudreveServiceWorkerPath('/sw.js'), false)
})

test('accepts only untampered and unexpired TOS entry tokens', () => {
  const token = createCloudreveEntryToken(ENTRY_SECRET, 1_700_000_000)

  assert.equal(isCloudreveEntryTokenValid(token, ENTRY_SECRET, 1_700_000_001), true)
  assert.equal(isCloudreveEntryTokenValid(token, `${ENTRY_SECRET}-wrong`, 1_700_000_001), false)
  const tamperedSuffix = token.endsWith('a') ? 'b' : 'a'
  assert.equal(isCloudreveEntryTokenValid(`${token.slice(0, -1)}${tamperedSuffix}`, ENTRY_SECRET, 1_700_000_001), false)
  assert.equal(isCloudreveEntryTokenValid(token, ENTRY_SECRET, 1_700_028_801), false)
  assert.equal(CLOUDREVE_ENTRY_COOKIE, 'TOS_CLOUDREVE_ENTRY')
})

test('SSO callback preserves browser caches and configures the local runtime only once', async () => {
  const configurationCalls = []
  const issuedTickets = []
  const server = createCloudreveProxyServer({
    entrySecret: ENTRY_SECRET,
    portalUrl: 'https://tos.example.test/tos/',
    ssoBridge: {
      async createBrowserSession(ticket) {
        issuedTickets.push(ticket)
        return {
          user: { id: 'cloud-user-1', nickname: 'User' },
          token: {
            access_token: 'access-secret',
            refresh_token: 'refresh-secret',
            access_expires: '2099-01-01T00:00:00Z',
            refresh_expires: '2099-02-01T00:00:00Z',
          },
        }
      },
    },
    provisioner: {
      enabled: true,
      async configureLocalRuntime(configuration) {
        configurationCalls.push(configuration)
        return { status: 'configured' }
      },
      async provision() {
        return { status: 'exists' }
      },
    },
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })

  try {
    const { port } = server.address()
    const response = await fetch(`http://127.0.0.1:${port}/tos/cloudreve-sso?code=one-time-code`)
    const body = await response.text()
    const secondResponse = await fetch(`http://127.0.0.1:${port}/tos/cloudreve-sso?code=second-code`)
    await secondResponse.body?.cancel()

    assert.equal(response.status, 200)
    assert.equal(response.headers.get('clear-site-data'), null)
    assert.equal(secondResponse.status, 200)
    assert.match(response.headers.get('set-cookie') ?? '', /TOS_CLOUDREVE_ENTRY=/)
    assert.match(body, /navigator\.serviceWorker\.getRegistrations/)
    assert.match(body, /tos_portal_url/)
    assert.match(body, /https:\/\/tos\.example\.test\/tos\//)
    assert.deepEqual(issuedTickets, ['one-time-code', 'second-code'])
    assert.deepEqual(configurationCalls, [{
      publicBaseUrl: 'http://localhost:15212/tos/cloudreve',
      storagePathRule: '/cloudreve/data/uploads/{uid}/{path}',
    }])
  } finally {
    await new Promise(resolve => server.close(resolve))
  }
})

test('server bridge can provision accounts without rewriting deployed Cloudreve runtime', async () => {
  let configurationCalls = 0
  const server = createCloudreveProxyServer({
    listenPort: 0,
    manageLocalRuntime: false,
    provisioner: {
      enabled: true,
      async configureLocalRuntime() {
        configurationCalls += 1
      },
      async provision() {
        return { status: 'exists' }
      },
    },
    ssoBridge: {
      async createBrowserSession() {
        throw new Error('not used')
      },
    },
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })

  try {
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(configurationCalls, 0)
  } finally {
    await new Promise(resolve => server.close(resolve))
  }
})
