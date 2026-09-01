const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')
const { pathToFileURL } = require('node:url')

const workflowPath = path.join(
  __dirname,
  '..',
  'automation-apps',
  'shipping-automation-demo',
  'modules',
  'packing-list-auto-download',
  'workflow.mjs',
)
const workflowSource = fs.readFileSync(workflowPath, 'utf8')
const detailRequestPath = path.join(
  __dirname,
  '..',
  'automation-apps',
  'shipping-automation-demo',
  'modules',
  'packing-list-auto-download',
  'detail-request.mjs',
)
const errorsPath = path.join(
  __dirname,
  '..',
  'automation-apps',
  'shipping-automation-demo',
  'modules',
  'packing-list-auto-download',
  'errors.mjs',
)
const moduleIndexPath = path.join(
  __dirname,
  '..',
  'automation-apps',
  'shipping-automation-demo',
  'modules',
  'packing-list-auto-download',
  'index.mjs',
)
let workflowModulePromise = null
let detailRequestModulePromise = null
let errorsModulePromise = null
let moduleIndexPromise = null

function loadWorkflowModule() {
  workflowModulePromise ||= import(pathToFileURL(workflowPath).href)
  return workflowModulePromise
}

function loadDetailRequestModule() {
  detailRequestModulePromise ||= import(pathToFileURL(detailRequestPath).href)
  return detailRequestModulePromise
}

function loadErrorsModule() {
  errorsModulePromise ||= import(pathToFileURL(errorsPath).href)
  return errorsModulePromise
}

function loadModuleIndex() {
  moduleIndexPromise ||= import(pathToFileURL(moduleIndexPath).href)
  return moduleIndexPromise
}

function createNavigationPage({
  failFirst = false,
  interruptWithSameTarget = false,
  recoverReadyAfterTimeout = false,
} = {}) {
  const targetUrl = 'https://network.infornexus.com/en/trade/PackingManifestView.jsp'
  const gotoTimeouts = []
  let currentUrl = 'about:blank'
  let gotoCalls = 0
  let evaluateCalls = 0
  let waitForUrlCalls = 0
  const visibleLocator = {
    async waitFor() {},
  }
  const page = {
    evaluate: async () => {
      evaluateCalls += 1
      return recoverReadyAfterTimeout && evaluateCalls === 2
    },
    frames: () => [],
    goto: async (url, options) => {
      gotoCalls += 1
      gotoTimeouts.push(options.timeout)
      if (failFirst && gotoCalls === 1) {
        currentUrl = recoverReadyAfterTimeout || interruptWithSameTarget ? targetUrl : 'about:blank'
        if (interruptWithSameTarget) {
          throw new Error(`page.goto: Navigation to "${targetUrl}" is interrupted by another navigation to "${targetUrl}"`)
        }
        throw new Error('page.goto: Timeout 6000ms exceeded')
      }
      currentUrl = url
    },
    isClosed: () => false,
    locator: () => ({ first: () => visibleLocator }),
    url: () => currentUrl,
    waitForLoadState: async () => {},
    waitForTimeout: async () => {},
    waitForURL: async (predicate) => {
      waitForUrlCalls += 1
      assert.equal(predicate(new URL(currentUrl)), true)
    },
  }
  return {
    page,
    targetUrl,
    gotoTimeouts,
    get gotoCalls() { return gotoCalls },
    get waitForUrlCalls() { return waitForUrlCalls },
  }
}

function createHomeNavigationPage({ commitTargetOnFailure = false, failureCount = 0 } = {}) {
  const targetUrl = 'https://network.infornexus.com/en/trade/Homepage.jsp?nav=Homenav'
  const gotoTimeouts = []
  let currentUrl = 'about:blank'
  let gotoCalls = 0
  const page = {
    goto: async (url, options) => {
      gotoCalls += 1
      gotoTimeouts.push(options.timeout)
      if (gotoCalls <= failureCount) {
        currentUrl = commitTargetOnFailure ? targetUrl : 'about:blank'
        throw new Error(`page.goto: Timeout ${options.timeout}ms exceeded`)
      }
      currentUrl = url
    },
    isClosed: () => false,
    url: () => currentUrl,
  }
  return {
    page,
    targetUrl,
    gotoTimeouts,
    get gotoCalls() { return gotoCalls },
  }
}

test('Infor home navigation applies the shared wait extension and retries internally once', async () => {
  const { navigateToInforHomeWithRetry } = await loadWorkflowModule()
  const harness = createHomeNavigationPage({ failureCount: 1 })
  const sleepCalls = []

  const result = await navigateToInforHomeWithRetry({
    config: { navigationTimeoutMs: 45000 },
    homeUrl: harness.targetUrl,
    page: harness.page,
    sleep: async (timeoutMs) => sleepCalls.push(timeoutMs),
  })

  assert.equal(result.attempts, 2)
  assert.equal(result.recoveredAfterTimeout, false)
  assert.equal(harness.gotoCalls, 2)
  assert.deepEqual(harness.gotoTimeouts, [13000, 13000])
  assert.deepEqual(sleepCalls, [1000])
})

test('Infor home timeout continues immediately when navigation already committed', async () => {
  const { navigateToInforHomeWithRetry } = await loadWorkflowModule()
  const harness = createHomeNavigationPage({ commitTargetOnFailure: true, failureCount: 1 })
  let sleepCalls = 0

  const result = await navigateToInforHomeWithRetry({
    config: { navigationTimeoutMs: 45000 },
    homeUrl: harness.targetUrl,
    page: harness.page,
    sleep: async () => { sleepCalls += 1 },
  })

  assert.equal(result.attempts, 1)
  assert.equal(result.recoveredAfterTimeout, true)
  assert.equal(harness.gotoCalls, 1)
  assert.equal(sleepCalls, 0)
})

test('exhausted Infor home retries remain resumable and use accurate failure copy', async () => {
  const { navigateToInforHomeWithRetry } = await loadWorkflowModule()
  const { formatPackingListAutoDownloadError } = await loadErrorsModule()
  const { resolvePackingListFailureCheckpointStatus } = await loadModuleIndex()
  const harness = createHomeNavigationPage({ failureCount: 2 })
  let capturedError = null

  await assert.rejects(
    navigateToInforHomeWithRetry({
      config: { navigationTimeoutMs: 45000 },
      homeUrl: harness.targetUrl,
      page: harness.page,
      sleep: async () => {},
    }),
    (error) => {
      capturedError = error
      return true
    },
  )

  assert.equal(harness.gotoCalls, 2)
  assert.equal(capturedError.checkpointStatus, 'interrupted')
  assert.equal(resolvePackingListFailureCheckpointStatus(capturedError), 'interrupted')
  const formatted = formatPackingListAutoDownloadError(capturedError)
  assert.equal(formatted.statusCode, 504)
  assert.equal(formatted.stage, '打开 Infor Nexus 首页')
  assert.match(formatted.message, /单次等待 13 秒，已自动重试 2 次/)
  assert.doesNotMatch(formatted.message, /Call log|\u001b|\[2m|\[22m/)
  assert.doesNotMatch(formatted.detail, /仍需继续|仍需补充/)

  const formattedAnsiError = formatPackingListAutoDownloadError(new Error(
    '\u001b[2mpage.goto: Timeout 12000ms exceeded.\nCall log:\n  - navigating to "https://network.infornexus.com/en/trade/Homepage.jsp?nav=Homenav"\u001b[22m',
  ))
  assert.equal(formattedAnsiError.stage, '打开 Infor Nexus 首页')
  assert.match(formattedAnsiError.message, /当前批次断点已保存/)
  assert.doesNotMatch(formattedAnsiError.message, /Call log|\u001b|\[2m|\[22m/)
})

test('PackingManifest navigation retries after 6 seconds instead of inheriting the 45-second default', async () => {
  const { navigateToPackingManifestWithRetry } = await loadWorkflowModule()
  const harness = createNavigationPage({ failFirst: true })
  const sleepCalls = []

  const result = await navigateToPackingManifestWithRetry({
    config: { navigationTimeoutMs: 45000 },
    page: harness.page,
    packingManifestUrl: harness.targetUrl,
    sleep: async (timeoutMs) => sleepCalls.push(timeoutMs),
  })

  assert.equal(result.attempts, 2)
  assert.equal(result.recoveredAfterTimeout, false)
  assert.equal(harness.gotoCalls, 2)
  assert.deepEqual(harness.gotoTimeouts, [6000, 6000])
  assert.deepEqual(sleepCalls, [250])
})

test('navigation timeout is accepted immediately when the PackingManifest PO filter is already usable', async () => {
  const { navigateToPackingManifestWithRetry } = await loadWorkflowModule()
  const harness = createNavigationPage({
    failFirst: true,
    recoverReadyAfterTimeout: true,
  })
  let sleepCalls = 0

  const result = await navigateToPackingManifestWithRetry({
    config: { navigationTimeoutMs: 45000 },
    page: harness.page,
    packingManifestUrl: harness.targetUrl,
    sleep: async () => { sleepCalls += 1 },
  })

  assert.equal(result.attempts, 1)
  assert.equal(result.recoveredAfterTimeout, true)
  assert.equal(harness.gotoCalls, 1)
  assert.deepEqual(harness.gotoTimeouts, [6000])
  assert.equal(sleepCalls, 0)
})

test('same-target PackingManifest navigation interruption waits for the committed page instead of issuing a second goto', async () => {
  const { navigateToPackingManifestWithRetry } = await loadWorkflowModule()
  const harness = createNavigationPage({
    failFirst: true,
    interruptWithSameTarget: true,
  })
  let sleepCalls = 0

  const result = await navigateToPackingManifestWithRetry({
    config: { navigationTimeoutMs: 45000 },
    page: harness.page,
    packingManifestUrl: harness.targetUrl,
    sleep: async () => { sleepCalls += 1 },
  })

  assert.equal(result.attempts, 1)
  assert.equal(result.recoveredAfterNavigationInterruption, true)
  assert.equal(result.recoveredAfterTimeout, false)
  assert.equal(harness.gotoCalls, 1)
  assert.equal(harness.waitForUrlCalls, 1)
  assert.deepEqual(harness.gotoTimeouts, [6000])
  assert.equal(sleepCalls, 0)
})

test('Packing List detail navigation accepts only the committed target folder and deduplicates it', async () => {
  const {
    buildPackingManifestDetailIdentity,
    isCommittedPackingManifestDetailUrl,
  } = await loadWorkflowModule()
  const target = 'https://network.infornexus.com/en/trade/PageResolver.jsp?pageResolverType=OrdersViewDocumentResolver&folderId=597400207001&docType=PackingManifest'
  const reordered = 'https://network.infornexus.com/en/trade/PageResolver.jsp?docType=PackingManifest&folderId=597400207001&pageResolverType=OrdersViewDocumentResolver'

  assert.equal(isCommittedPackingManifestDetailUrl(reordered, target), true)
  assert.equal(
    isCommittedPackingManifestDetailUrl(target.replace('597400207001', '597400207002'), target),
    false,
  )
  assert.equal(
    isCommittedPackingManifestDetailUrl('https://network.infornexus.com/en/trade/PackingManifestView.jsp#results', target),
    false,
  )
  assert.equal(
    isCommittedPackingManifestDetailUrl('https://login.microsoftonline.com/common/oauth2/authorize', target),
    false,
  )
  assert.equal(buildPackingManifestDetailIdentity({ href: target }), 'folder:597400207001')
  assert.equal(buildPackingManifestDetailIdentity({ rawHref: reordered }), 'folder:597400207001')
})

test('approved detail HTML uses authenticated requests to save the PDF without opening or clicking the detail page', async () => {
  const {
    downloadApprovedPackingManifestPdfByDetailRequest,
    isPackingManifestDetailHtmlStronglyApproved,
  } = await loadDetailRequestModule()
  const detailUrl = 'https://network.infornexus.com/en/trade/PageResolver.jsp?docType=PackingManifest&folderId=123456789'
  const pdfUrl = 'https://network.infornexus.com/en/trade/PackingManifestPDF.jsp?key=123456789'
  const pdf = Buffer.from('%PDF-1.7\nrequest-first-test')
  const requests = []
  const context = {
    request: {
      get: async (url, options) => {
        requests.push({ url, options })
        if (url === detailUrl) {
          return {
            ok: () => true,
            text: async () => `<html><input type="button" value="Reopen"><script>const pdf='PackingManifestPDF.jsp?key=123456789'</script></html>`,
            url: () => detailUrl,
          }
        }
        assert.equal(url, pdfUrl)
        return { body: async () => pdf }
      },
    },
  }
  const directory = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'tos-plad-request-first-'))
  const filePath = path.join(directory, 'Packing list NO-001.pdf')

  try {
    assert.equal(isPackingManifestDetailHtmlStronglyApproved('<div>Approval History: Approve</div>'), false)
    assert.equal(isPackingManifestDetailHtmlStronglyApproved('<button aria-label="Reopen"></button>'), true)
    assert.equal(isPackingManifestDetailHtmlStronglyApproved('<input type="hidden" value="Reopen">'), false)
    assert.equal(isPackingManifestDetailHtmlStronglyApproved('<button>Reopen</button><button>Approve</button>'), false)

    const result = await downloadApprovedPackingManifestPdfByDetailRequest({
      context,
      detailUrl,
      fileName: path.basename(filePath),
      filePath,
      referer: 'https://network.infornexus.com/en/trade/PackingManifestView.jsp',
    })

    assert.equal(result.downloadSource, 'packing-manifest-approved-detail-request')
    assert.equal(result.alreadyApproved, true)
    assert.deepEqual(await fs.promises.readFile(filePath), pdf)
    assert.deepEqual(requests.map((item) => item.options.timeout), [4000, 9000])
  } finally {
    await fs.promises.rm(directory, { recursive: true, force: true })
  }
})

test('result fingerprint rejects stale PO rows and stale No Results', async () => {
  const { isPackingManifestSearchResultFresh } = await loadWorkflowModule()
  const oldRow = '567723209555|0902577675|Pending'
  const oldNoResults = 'Packing List Status|No Results'

  assert.equal(isPackingManifestSearchResultFresh({
    previousResultFingerprint: oldRow,
    currentResultFingerprint: oldRow,
  }), false)
  assert.equal(isPackingManifestSearchResultFresh({
    previousResultFingerprint: oldNoResults,
    currentResultFingerprint: oldNoResults,
  }), false)
  assert.equal(isPackingManifestSearchResultFresh({
    previousResultFingerprint: oldRow,
    currentResultFingerprint: '567723999999|0902694567|Pending',
  }), true)
  assert.equal(isPackingManifestSearchResultFresh({
    previousResultFingerprint: oldNoResults,
    currentResultFingerprint: oldNoResults,
    responseObserved: true,
    responseAgeMs: 249,
    unchangedResultGraceMs: 250,
  }), false)
  assert.equal(isPackingManifestSearchResultFresh({
    previousResultFingerprint: oldNoResults,
    currentResultFingerprint: oldNoResults,
    responseObserved: true,
    responseAgeMs: 250,
    unchangedResultGraceMs: 250,
  }), false)
})

test('FlexView response candidate must belong to the requested PO', async () => {
  const { choosePreferredPackingManifestResponseCandidate } = await loadWorkflowModule()
  const candidateA = 'PageResolver.jsp?folderId=567723209555&docType=PackingManifest'
  const candidateB = 'PageResolver.jsp?folderId=567723999999&docType=PackingManifest'
  const text = [
    `${candidateA} 0902577675 Active`,
    'x'.repeat(4000),
    `${candidateB} 0902694567 Pending`,
  ].join(' ')

  assert.equal(
    choosePreferredPackingManifestResponseCandidate(text, [candidateA, candidateB], '0902694567'),
    candidateB,
  )
  assert.equal(
    choosePreferredPackingManifestResponseCandidate(`${candidateA} Pending`, [candidateA], '0902694567'),
    '',
  )
})

test('same PO strictly prefers the Pending row when Pending and Active coexist', async () => {
  const {
    choosePreferredPackingManifestResponseCandidate,
    choosePreferredPackingManifestRowCandidate,
    extractPackingManifestSearchOutcomeFromResponse,
  } = await loadWorkflowModule()
  const poNumber = '0902793109'
  const activeCandidate = 'PageResolver.jsp?pageResolverType=OrdersViewDocumentResolver&folderId=584176996069&docType=PackingManifest'
  const pendingCandidate = 'PageResolver.jsp?pageResolverType=OrdersViewDocumentResolver&folderId=584311266374&docType=PackingManifest'
  const adjacentResponseText = [
    `${activeCandidate} 0902793078, ${poNumber}, 0902793346 Active`,
    `${pendingCandidate} ${poNumber} Pending`,
  ].join(' ')
  const tableResponseText = [
    `<tr><td><a href="${activeCandidate}">584176996069</a></td><td>0902793078, ${poNumber}, 0902793346</td><td>Active</td></tr>`,
    `<tr><td><a href="${pendingCandidate}">584311266374</a></td><td>${poNumber}</td><td>Pending</td></tr>`,
  ].join('')
  const screenshotOrderResponseText = [
    `<tr><td><a href="${pendingCandidate}">584311266374</a></td><td>${poNumber}</td><td>Pending</td></tr>`,
    `<tr><td><a href="${activeCandidate}">584176996069</a></td><td>0902793078, ${poNumber}, 0902793346</td><td>Active</td></tr>`,
  ].join('')

  assert.equal(
    choosePreferredPackingManifestResponseCandidate(
      adjacentResponseText,
      [activeCandidate, pendingCandidate],
      poNumber,
    ),
    pendingCandidate,
  )
  assert.equal(
    choosePreferredPackingManifestResponseCandidate(
      screenshotOrderResponseText,
      [pendingCandidate, activeCandidate],
      poNumber,
    ),
    pendingCandidate,
  )
  assert.equal(
    choosePreferredPackingManifestResponseCandidate(
      tableResponseText,
      [activeCandidate, pendingCandidate],
      poNumber,
    ),
    pendingCandidate,
  )
  const responseOutcome = await extractPackingManifestSearchOutcomeFromResponse({
    body: async () => Buffer.from(tableResponseText),
    url: () => 'https://network.infornexus.com/remotes/f2.bridge/inline.gtnexus.trade.flexView',
  }, 'https://network.infornexus.com/en/trade/PackingManifestView.jsp', poNumber)
  assert.equal(responseOutcome.linkInfo.text, '584311266374')
  assert.equal(responseOutcome.linkInfo.status, 'Pending')
  assert.equal(responseOutcome.linkInfo.preferredStatus, 'Pending')
  assert.equal(responseOutcome.linkInfo.responseCandidateCount, 2)
  assert.equal(responseOutcome.linkInfo.requiresDomConfirmation, true)

  const activeRow = {
    status: 'Active',
    poNumbers: ['0902793078', poNumber, '0902793346'],
    linkInfo: { href: `https://network.infornexus.com/en/trade/${activeCandidate}` },
  }
  const pendingRow = {
    status: 'Pending',
    poNumbers: [poNumber],
    linkInfo: { href: `https://network.infornexus.com/en/trade/${pendingCandidate}` },
  }
  assert.equal(
    choosePreferredPackingManifestRowCandidate([activeRow, pendingRow], poNumber),
    pendingRow,
  )
  assert.equal(
    choosePreferredPackingManifestRowCandidate([pendingRow, activeRow], poNumber),
    pendingRow,
  )
  assert.equal(
    choosePreferredPackingManifestRowCandidate([
      activeRow,
      {
        status: '',
        poNumbers: [poNumber],
        linkInfo: { href: 'https://network.infornexus.com/en/trade/unresolved-result' },
      },
    ], poNumber),
    null,
  )
})

test('an Active row still runs when it is the only result for the requested PO', async () => {
  const {
    choosePreferredPackingManifestResponseCandidate,
    choosePreferredPackingManifestRowCandidate,
  } = await loadWorkflowModule()
  const poNumber = '0902793109'
  const activeCandidate = 'PageResolver.jsp?pageResolverType=OrdersViewDocumentResolver&folderId=584176996069&docType=PackingManifest'
  const activeRow = {
    status: 'Active',
    poNumbers: ['0902793078', poNumber, '0902793346'],
    linkInfo: { href: `https://network.infornexus.com/en/trade/${activeCandidate}` },
  }

  assert.equal(
    choosePreferredPackingManifestResponseCandidate(
      `${activeCandidate} 0902793078, ${poNumber}, 0902793346 Active`,
      [activeCandidate],
      poNumber,
    ),
    activeCandidate,
  )
  assert.equal(
    choosePreferredPackingManifestRowCandidate([activeRow], poNumber),
    activeRow,
  )
})

test('transient detail, approval and PDF errors retry once and then recover', async () => {
  const { runPackingManifestDownloadWithRetry } = await loadWorkflowModule()
  let attempts = 0
  const retryEvents = []
  const sleepCalls = []

  const result = await runPackingManifestDownloadWithRetry(async () => {
    attempts += 1
    if (attempts === 1) {
      throw new Error('Timeout waiting for PDF response')
    }
    return { fileName: 'Packing list NO-001.pdf' }
  }, {
    onRetry: async (event) => retryEvents.push(event),
    sleep: async (timeoutMs) => sleepCalls.push(timeoutMs),
  })

  assert.equal(attempts, 2)
  assert.equal(result.attemptCount, 2)
  assert.equal(result.retried, true)
  assert.match(result.previousError, /PDF response/)
  assert.equal(result.value.fileName, 'Packing list NO-001.pdf')
  assert.deepEqual(sleepCalls, [400])
  assert.equal(retryEvents.length, 1)
  assert.equal(retryEvents[0].attempt, 1)
  assert.equal(retryEvents[0].nextAttempt, 2)
})

test('retry policy accepts gateway errors but rejects session expiry and closed pages', async () => {
  const {
    isRetryablePackingManifestDownloadError,
    runPackingManifestDownloadWithRetry,
  } = await loadWorkflowModule()

  const gatewayError = Object.assign(new Error('Bad Gateway'), { httpStatus: 502 })
  assert.equal(isRetryablePackingManifestDownloadError(gatewayError), true)
  assert.equal(isRetryablePackingManifestDownloadError(new Error('View PDF result not ready')), true)
  assert.equal(isRetryablePackingManifestDownloadError(new Error('Infor Nexus login session expired')), false)
  assert.equal(isRetryablePackingManifestDownloadError(new Error('Target page has been closed')), false)
  assert.equal(isRetryablePackingManifestDownloadError(new Error('HTTP 403 forbidden')), false)
  assert.equal(isRetryablePackingManifestDownloadError(new Error('PDF request failed: HTTP 403 forbidden')), false)
  assert.equal(isRetryablePackingManifestDownloadError(new Error('Approve permission denied')), false)

  for (const permanentError of [
    new Error('Infor Nexus login session expired'),
    new Error('Target page has been closed'),
    new Error('HTTP 403 forbidden'),
  ]) {
    let attempts = 0
    await assert.rejects(
      runPackingManifestDownloadWithRetry(async () => {
        attempts += 1
        throw permanentError
      }, { sleep: async () => {} }),
      permanentError,
    )
    assert.equal(attempts, 1)
  }
})

test('checkpoint persistence rejects a server-relative backend URL before attempting fetch', async () => {
  const { persistPackingListAutoDownloadCheckpoint } = await loadWorkflowModule()
  let fetchCalls = 0

  const result = await persistPackingListAutoDownloadCheckpoint({
    checkpoint: {
      enabled: true,
      backendBaseUrl: '/tos/desktop-api',
      batchId: 'relative-backend-batch',
      fetch: async () => {
        fetchCalls += 1
        throw new Error('fetch should not be called')
      },
    },
  }, {
    allGroups: [],
    groupResults: [],
    status: 'running',
  })

  assert.equal(result.ok, false)
  assert.equal(fetchCalls, 0)
  assert.match(result.error, /绝对 HTTP\(S\) URL/)
})

test('two consecutive transient failures stop after the configured second attempt', async () => {
  const { runPackingManifestDownloadWithRetry } = await loadWorkflowModule()
  let attempts = 0
  let retries = 0

  await assert.rejects(
    runPackingManifestDownloadWithRetry(async () => {
      attempts += 1
      throw new Error('PDF download timed out')
    }, {
      onRetry: async () => { retries += 1 },
      sleep: async () => {},
    }),
    /PDF download timed out/,
  )
  assert.equal(attempts, 2)
  assert.equal(retries, 1)
})

test('PO filter triggers one Apply and gates normal result reads with freshness options', () => {
  const start = workflowSource.indexOf('function fillPackingManifestPoFilter(')
  const end = workflowSource.indexOf('function clickPackingManifestApplyButton(', start)
  assert.notEqual(start, -1)
  assert.notEqual(end, -1)
  const section = workflowSource.slice(start, end)

  assert.equal((section.match(/clickPackingManifestApplyButton\(/g) || []).length, 1)
  assert.doesNotMatch(section, /input\.press\("Enter"/)
  assert.match(section, /resultFingerprintBeforeApply/)
  assert.match(section, /authoritativeOutcome/)
  assert.ok((section.match(/freshnessOptions/g) || []).length >= 3)
  assert.doesNotMatch(section, /: 1800\)/)
})

test('PDF download is request-first and browser fallback events stay bound to the owning page', () => {
  const start = workflowSource.indexOf('function downloadPackingManifestPdfForGroup(')
  const end = workflowSource.indexOf('function ensurePackingManifestApproval(', start)
  assert.notEqual(start, -1)
  assert.notEqual(end, -1)
  const section = workflowSource.slice(start, end)
  const approvedRequestFirstIndex = section.indexOf('downloadApprovedPackingManifestPdfByDetailRequest({')
  const detailNavigationIndex = section.indexOf('openPackingManifestDetailByUrl(')
  const requestFirstIndex = section.indexOf('downloadPackingManifestPdfByDetailRequest({')
  const clickFallbackIndex = section.indexOf('openPackingManifestViewPdfMenuItem(')

  assert.ok(approvedRequestFirstIndex >= 0)
  assert.ok(detailNavigationIndex > approvedRequestFirstIndex)
  assert.ok(requestFirstIndex >= 0)
  assert.ok(clickFallbackIndex > requestFirstIndex)
  assert.match(section, /preferredStatus \|\| ""\)\.toLowerCase\(\) !== "pending"/)
  assert.match(section, /downloadPage\.waitForResponse\(/)
  assert.match(section, /candidate\.waitForResponse\(/)
  assert.match(section, /downloadPage\.waitForEvent\("popup"/)
  assert.doesNotMatch(section, /context\.waitForEvent\("response"/)
  assert.doesNotMatch(section, /context\.pages\(\)/)
})

test('Packing List detail fallback always receives a defined logger', () => {
  const start = workflowSource.indexOf('function downloadPackingManifestPdfForGroup(')
  const end = workflowSource.indexOf('function ensurePackingManifestApproval(', start)
  assert.notEqual(start, -1)
  assert.notEqual(end, -1)
  const section = workflowSource.slice(start, end)

  assert.match(section, /\blog\s*=\s*\(\)\s*=>\s*\{\}/)
  assert.match(section, /openPackingManifestDetailByUrl\([\s\S]*?\},\s*config,\s*log\)/)
})

test('critical browser waits are capped before applying the shared wait extension', () => {
  assert.doesNotMatch(workflowSource, /timeout:\s*config\.navigationTimeoutMs/)
  assert.match(workflowSource, /PACKING_MANIFEST_BOOTSTRAP_NAVIGATION_WAIT_MS = extendPackingListWait\(12000\)/)
  assert.match(workflowSource, /PACKING_MANIFEST_BOOTSTRAP_MAX_ATTEMPTS = 2/)
  assert.match(workflowSource, /PACKING_MANIFEST_DETAIL_NAVIGATION_WAIT_MS = extendPackingListWait\(6000\)/)
  assert.match(workflowSource, /PACKING_MANIFEST_APPROVAL_TOTAL_WAIT_MS = extendPackingListWait\(12000\)/)
  assert.match(workflowSource, /const maxAttempts = 2;\s*const approvalDeadline/)
  assert.match(workflowSource, /const maxFilterAttempts = 2/g)
})

test('all production Packing List PDF entry points use the transient retry wrapper', () => {
  assert.equal((workflowSource.match(/downloadPackingManifestPdfForGroupWithRetry\(\{/g) || []).length, 2)
  assert.doesNotMatch(workflowSource, /await downloadPackingManifestPdfForGroup\(\{/)
})

test('production workers record an exhausted internal failure before tail requeue and final fallback', () => {
  const start = workflowSource.indexOf('function processPackingManifestGroupsWithConcurrency(')
  const end = workflowSource.indexOf('function reportPackingManifestGroupBatchProgress(', start)
  const section = workflowSource.slice(start, end)

  assert.match(workflowSource, /PACKING_MANIFEST_DOWNLOAD_MAX_ATTEMPTS = 2/)
  assert.match(workflowSource, /PACKING_MANIFEST_GROUP_MAX_ATTEMPTS = 2/)
  assert.match(section, /maxItemAttempts: PACKING_MANIFEST_GROUP_MAX_ATTEMPTS/)
  assert.match(section, /retryScheduled: !rawResult\?\.ok && itemAttempt < maxItemAttempts/)
  assert.match(section, /await persistCompletedResult\(result\)/)
  assert.match(section, /shouldRetryItem: \(\{ result \}\) => !result\?\.ok/)
  assert.match(section, /recorded failure and requeued at the tail/)
  assert.match(section, /retryExhausted: !rawResult\?\.ok && itemAttempt >= maxItemAttempts/)
})
