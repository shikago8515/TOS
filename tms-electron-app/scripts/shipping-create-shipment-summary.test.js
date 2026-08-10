const assert = require('assert')
const fs = require('fs')
const path = require('path')
const test = require('node:test')

const serverSource = fs.readFileSync(
  path.join(__dirname, '..', 'automation-apps', 'shipping-automation-demo', 'server.mjs'),
  'utf8',
)

test('Create Shipment waits for the Summary form instead of treating navigation as ready', () => {
  const waitSection = getFunctionSection(
    'waitForCreateShipmentNextStep',
    'applyCreateShipmentIssueDate',
  )

  assert.match(waitSection, /Math\.max\(15000, Number\(config\.navigationTimeoutMs/)
  assert.match(waitSection, /await isCreateShipmentSummaryReady\(page\)/)
  assert.match(waitSection, /loggedUrlTransition = true/)
  assert.match(waitSection, /loggedWorkspaceTransition = true/)
  assert.doesNotMatch(
    waitSection,
    /currentUrl !== previousUrl[\s\S]{0,320}?\n\s*return;/,
    'a URL transition must not complete the wait before Summary controls render',
  )
  assert.doesNotMatch(
    waitSection,
    /if \(!workspaceVisible[\s\S]{0,320}?\n\s*return;/,
    'the old workspace disappearing must not complete the wait before Summary controls render',
  )
})

test('Create Shipment retries Issue Date detection and supports current legacy field variants', () => {
  const issueDateSection = getFunctionSection(
    'applyCreateShipmentIssueDate',
    'applyCreateShipmentInvoiceNumber',
  )

  assert.match(issueDateSection, /applyCreateShipmentDateWithRetry/)
  assert.match(serverSource, /select\[id\*=\\"issueDate\\" i\]\[id\$=\\"_month\\" i\]/)
  assert.match(serverSource, /select\[name\*=\\"issueDate\\" i\]\[name\$=\\"_year\\" i\]/)
  assert.match(serverSource, /input\[id\*=\\"issueDate\\" i\]\[id\$=\\"_month\\" i\]/)
  assert.match(serverSource, /input\[name\*=\\"issueDate\\" i\]\[name\$=\\"_year\\" i\]/)
  assert.match(serverSource, /collectCreateShipmentSummaryDiagnostics/)
  const selectorSection = getFunctionSection(
    'applyCreateShipmentDateBySelectors',
    'applyCreateShipmentDateByLabel',
  )
  assert.match(selectorSection, /setCreateShipmentSelectByCandidates/)
  assert.match(serverSource, /control instanceof HTMLInputElement/)
  assert.match(serverSource, /HTMLInputElement\.prototype, "value"/)
  assert.match(
    serverSource,
    /function normalizeIssueDateParts\(value\) \{\s*return parseXinlongtaiBusinessDate\(value\)/,
    'VENT and Xinlongtai Create Shipment dates must share the M/d/yy-compatible parser',
  )
  assert.doesNotMatch(
    selectorSection,
    /\.selectOption\(/,
    'legacy Summary date selects must support labels whose option values differ from their visible text',
  )
})

test('Create Shipment continues through Invoice, Preview, PDF, and Shipping Approve after an earlier stage fails', () => {
  const processSection = getFunctionSection(
    'processCreateShipmentEquipmentId',
    'downloadCreateShipmentPreviewPdfSafely',
  )

  assert.match(processSection, /const runStage = async \(stage, operation\)/)
  assert.match(processSection, /runStage\("issue-date"/)
  assert.match(processSection, /runStage\("invoice-number"/)
  assert.match(processSection, /runStage\("shipment-date"/)
  assert.ok(
    processSection.indexOf('runStage("origin-declaration"') < processSection.indexOf('runStage("shipment-date"'),
    "Xinlongtai should verify both remark fields before applying Ex-Factory Date",
  )
  assert.match(processSection, /runStage\("preview-open"/)
  assert.match(processSection, /downloadCreateShipmentPreviewPdfSafely/)
  assert.match(processSection, /runStage\("shipping-approve"/)
  assert.ok(
    processSection.indexOf('downloadCreateShipmentPreviewPdfSafely') < processSection.indexOf('runStage("shipping-approve"'),
    'Shipping Approve must run after the existing Preview PDF step',
  )
  assert.match(processSection, /const stageFailures = stageResults\.filter/)
  assert.match(processSection, /ok: stageFailures\.length === 0/)
})

test('Shipping Approve records customer-page feedback and exposes it in the result workbook', () => {
  const approveSection = getFunctionSection(
    'clickCreateShipmentApproveAndReadFeedback',
    'acknowledgeCreateShipmentSignatureIfPresent',
  )
  const signatureSection = getFunctionSection(
    'acknowledgeCreateShipmentSignatureIfPresent',
    'resolveVisibleCreateShipmentAction',
  )
  const workbookSection = getFunctionSection(
    'writeRunResultWorkbook',
    'styleShippingApproveFeedbackWorkbook',
  )
  const rowStart = serverSource.indexOf('function buildCreateShipmentWorkbookRows')
  const rowEnd = serverSource.indexOf('function buildCartonRangeCheckWorkbookRows', rowStart + 1)
  assert.notEqual(rowStart, -1, 'buildCreateShipmentWorkbookRows must exist')
  assert.notEqual(rowEnd, -1, 'buildCartonRangeCheckWorkbookRows must follow Create Shipment rows')
  const rowSection = serverSource.slice(rowStart, rowEnd)

  assert.match(serverSource, /CREATE_SHIPMENT_APPROVE_BUTTON_SELECTOR/)
  assert.match(serverSource, /CREATE_SHIPMENT_REOPEN_BUTTON_SELECTOR/)
  assert.match(serverSource, /CREATE_SHIPMENT_SIGNATURE_OK_BUTTON_SELECTOR/)
  assert.match(approveSection, /acknowledgeCreateShipmentSignatureIfPresent/)
  assert.match(signatureSection, /while \(Date\.now\(\) < deadline && !okButton\)/)
  assert.match(signatureSection, /resolveVisibleCreateShipmentAction\([\s\S]*"Ok"/)
  assert.doesNotMatch(signatureSection, /getByText\(\/\^ACKNOWLEDGE SIGNATURE/)
  assert.match(signatureSection, /state: "hidden"/)
  assert.match(approveSection, /readInforNexusDocumentFeedback\(page\)/)
  assert.match(approveSection, /warningNeedsConfirmation/)
  assert.match(workbookSection, /shippingApproveErrorType/)
  assert.match(workbookSection, /shippingApproveErrorMessage/)
  assert.match(rowSection, /feedbackTypeLabel/)
  assert.match(serverSource, /"validation-error": \{ fill: "FFFFC7CE"/)
  assert.match(serverSource, /warning: \{ fill: "FFFFEB9C"/)
})

test('Shipping exposes one consolidated result workbook and keeps auxiliary failures inside it', () => {
  const persistSection = getFunctionSection(
    'persistRunArtifacts',
    'persistCreateShipmentPreviewPdfArtifacts',
  )

  assert.match(serverSource, /createShippingConsolidatedResultWorkbookBuffer/)
  assert.match(persistSection, /createShippingConsolidatedResultWorkbookBuffer/)
  assert.match(persistSection, /resultExcelUrl/)
  assert.doesNotMatch(persistSection, /failedExcelName/)
  assert.doesNotMatch(persistSection, /cartonRangeCheckExcelName/)
  assert.doesNotMatch(persistSection, /latestResultExcelUrl/)
  assert.doesNotMatch(persistSection, /failedPoExcelUrl/)
})

test('Xinlongtai advances immediately when the equipment update success notice appears', () => {
  assert.match(
    serverSource,
    /fastSuccessNotice: !isAssignEquipmentShipmentScanAction\(shipmentScanAction\)/,
  )
  const applySection = getFunctionSection(
    'applyChangeEquipmentIdDialog',
    'getVisibleEquipmentUpdateSuccessText',
  )
  assert.match(applySection, /await getVisibleEquipmentUpdateSuccessText\(page\)/)
  assert.match(applySection, /Detected successful equipment update notice/)
  assert.match(applySection, /waitedMs: Date\.now\(\) - startedAt/)
})

test('Xinlongtai verifies both remark textareas before opening Preview', () => {
  const applySection = getFunctionSection(
    'applyCreateShipmentOriginDeclaration',
    'fillAndVerifyCreateShipmentOriginDeclaration',
  )
  const verificationSection = getFunctionSection(
    'fillAndVerifyCreateShipmentOriginDeclaration',
    'readCreateShipmentOriginDeclarationState',
  )
  const stateSection = getFunctionSection(
    'readCreateShipmentOriginDeclarationState',
    'resolveStatementOnOriginTextarea',
  )
  const fillSection = getFunctionSection(
    'fillCreateShipmentTextarea',
    'resolveCreateShipmentOriginDeclarationDecision',
  )

  assert.match(applySection, /fillAndVerifyCreateShipmentOriginDeclaration/)
  assert.match(verificationSection, /CREATE_SHIPMENT_ORIGIN_DECLARATION_FILL_ATTEMPTS/)
  assert.match(verificationSection, /stableVerification/)
  assert.match(verificationSection, /Statement On Origin/)
  assert.match(verificationSection, /Packing List Notes/)
  assert.match(serverSource, /applyCreateShipmentDateByDateCode\(page, "EXFACTORY", issueDateParts\)/)
  assert.match(serverSource, /Populate the complete triplet before firing Infor's inline change handlers/)
  assert.match(serverSource, /fullStringValue\.match\(\/\^0\*\(\\d\{1,2\}\)/)
  assert.match(serverSource, /Number\(monthControl\.value\) === Number\(month\)/)
  assert.match(serverSource, /applied: controlsMatch && fullStringMatches/)
  assert.doesNotMatch(serverSource, /fullStringValue === expectedFullString/)
  assert.match(stateSection, /statementTextarea\.inputValue\(\)/)
  assert.match(stateSection, /notesTextarea\.inputValue\(\)/)
  assert.match(fillSection, /await locator\.focus\(\)/)
  assert.match(fillSection, /node\.blur\(\)/)
  assert.doesNotMatch(fillSection, /dispatchEvent\(new Event\("blur"/)
})

test('Xinlongtai saves a visible Preview PDF modal without waiting for a popup timeout', () => {
  const downloadSection = getFunctionSection(
    'downloadCreateShipmentPreviewPdfFromToolbar',
    'openCreateShipmentPreviewPdfModalFromDetailPageIfNeeded',
  )
  const frameSection = getFunctionSection(
    'waitForCreateShipmentPreviewPdfFrame',
    'deriveCreateShipmentPreviewPdfUrlFromPage',
  )

  assert.match(downloadSection, /const firstPdfSurface = await Promise\.race\(\[/)
  assert.match(downloadSection, /waitForCreateShipmentPreviewPdfFrame\(page, createShipmentBatch/)
  assert.match(downloadSection, /timeoutMs: 3000/)
  assert.match(downloadSection, /source: "preview-modal-iframe-request"/)
  assert.match(downloadSection, /delayMs\(2500\)/)
  assert.doesNotMatch(downloadSection, /popup = await popupPromise/)
  assert.match(frameSection, /requestedTimeoutMs = Number\(options\?\.timeoutMs/)
})

test('Wandai and Xinlongtai download Preview PDF by authenticated request before using the View PDF menu', () => {
  const downloadSection = getFunctionSection(
    'downloadCreateShipmentPreviewPdf',
    'downloadCreateShipmentPreviewPdfFromToolbar',
  )

  assert.match(
    serverSource,
    /batch\.preferDirectPreviewPdfRequest = Boolean\(downloadPreviewPdf\)/,
  )
  assert.match(downloadSection, /createShipmentBatch\?\.preferDirectPreviewPdfRequest[\s\S]*initialPdfInfo\?\.pdfUrl/)
  assert.match(downloadSection, /!createShipmentBatch\?\.previewPdfDirectRequestExhausted/)
  assert.match(downloadSection, /createShipmentBatch\.previewPdfDirectRequestExhausted = true/)
  assert.match(downloadSection, /source: "preview-page-direct-request"/)
  assert.match(downloadSection, /fetchAttempts: CREATE_SHIPMENT_PREVIEW_PDF_FETCH_ATTEMPTS/)
  assert.match(downloadSection, /requestTimeoutMs: 10000/)
  assert.ok(
    downloadSection.indexOf('source: "preview-page-direct-request"')
      < downloadSection.indexOf('downloadCreateShipmentPreviewPdfFromToolbar'),
    'the authenticated direct request must run before the View PDF toolbar fallback',
  )
})

test('Wandai and Xinlongtai recover a transient Infor Nexus gateway page without rerunning Create Shipment', () => {
  const processSection = getFunctionSection(
    'processCreateShipmentEquipmentId',
    'downloadCreateShipmentPreviewPdfSafely',
  )
  const recoveryStart = serverSource.indexOf('async function recoverCreateShipmentPreviewPage')
  const recoveryEnd = serverSource.indexOf('async function delayMsWithPage', recoveryStart)
  const recoverySection = serverSource.slice(recoveryStart, recoveryEnd)
  const previewSection = getFunctionSection(
    'clickCreateShipmentPreviewStep',
    'downloadCreateShipmentPreviewPdf',
  )

  assert.match(serverSource, /const CREATE_SHIPMENT_PREVIEW_PDF_FETCH_ATTEMPTS = 4/)
  assert.match(serverSource, /const CREATE_SHIPMENT_PREVIEW_PAGE_RECOVERY_ATTEMPTS = 4/)
  assert.match(serverSource, /inspectInforNexusTransientGatewayPage/)
  assert.match(previewSection, /recoverCreateShipmentPreviewPage/)
  assert.ok(
    previewSection.indexOf('currentGatewayInfo') < previewSection.indexOf('previewLink.waitFor'),
    'an existing 502 page must recover before waiting for a Preview button that is no longer present',
  )
  assert.match(recoverySection, /page\.goto\(previewUrl/)
  assert.match(recoverySection, /isCreateShipmentPreviewDetailPage\(page\)/)
  assert.doesNotMatch(recoverySection, /openCreateShipmentDialog|clickCreateShipmentWorkspaceButton/)
  assert.equal(
    (processSection.match(/clickCreateShipmentWorkspaceButton/g) || []).length,
    1,
    'gateway recovery must not add another Create Shipment submission',
  )
})

test('Xinlongtai retries a stalled Create Shipment inside the existing business step only', () => {
  const prepareSection = getFunctionSection(
    'prepareCreateShipmentSelectionWithRetry',
    'submitCreateShipmentWithRetry',
  )
  const submitSection = getFunctionSection(
    'submitCreateShipmentWithRetry',
    'downloadCreateShipmentPreviewPdfSafely',
  )

  assert.match(serverSource, /const CREATE_SHIPMENT_PREPARE_ATTEMPTS = 3/)
  assert.match(serverSource, /const CREATE_SHIPMENT_SUBMIT_ATTEMPTS = 3/)
  assert.match(prepareSection, /prepareCreateShipmentSelectionWithRetry/)
  assert.match(prepareSection, /recoverInforNexusPackByScanPage/)
  assert.match(prepareSection, /!isBusinessDataEmptyError\(error\)/)
  assert.match(submitSection, /isCreateShipmentSummaryReady\(page\)/)
  assert.match(submitSection, /isCreateShipmentNoCommitError\(error\)/)
  assert.match(submitSection, /getCreateShipmentWorkspace\(page\)/)
  assert.equal(
    (submitSection.match(/clickCreateShipmentWorkspaceButton/g) || []).length,
    1,
    'the bounded retry loop should own the existing Create Shipment click without adding a second business branch',
  )
})

test('Create Shipment repairs a matched row whose checkbox state does not settle', () => {
  const selectionSection = getFunctionSection(
    'selectCreateShipmentGridRows',
    'clickCreateShipmentWorkspaceButton',
  )
  const prepareSection = getFunctionSection(
    'prepareCreateShipmentSelectionWithRetry',
    'submitCreateShipmentWithRetry',
  )

  assert.match(serverSource, /const CREATE_SHIPMENT_ROW_SELECTION_TIMEOUT_MS = 20000/)
  assert.match(selectionSection, /tr\.x-grid3-row:visible/)
  assert.match(selectionSection, /scrollIntoViewIfNeeded/)
  assert.match(selectionSection, /let readbackPlan = await getCreateShipmentGridSelectionPlanExact/)
  assert.match(selectionSection, /retryChecker\.evaluate/)
  assert.match(selectionSection, /INFORNEXUS_CREATE_SHIPMENT_SELECTION_INCOMPLETE/)
  assert.doesNotMatch(selectionSection, /grid rows were not fully selected/)
  assert.ok(
    selectionSection.indexOf('missingTargetPairCount')
      < selectionSection.indexOf('INFORNEXUS_CREATE_SHIPMENT_SELECTION_INCOMPLETE'),
    'only genuinely missing PO/equipment pairs should be classified as business-data-empty',
  )
  assert.match(prepareSection, /!isBusinessDataEmptyError\(error\)/)
})

test('Infor Nexus 504 pages refresh and resume the current Shipment Scan or Summary page', () => {
  const packByScanRecoverySection = getFunctionSection(
    'recoverInforNexusPackByScanPage',
    'recoverCreateShipmentSummaryPage',
  )
  const summaryRecoverySection = getFunctionSection(
    'recoverCreateShipmentSummaryPage',
    'recoverCreateShipmentPreviewPage',
  )
  const shipmentGridSection = getFunctionSection(
    'waitForShipmentGridRows',
    'selectShipmentGridRows',
  )
  const createGridSection = getFunctionSection(
    'waitForCreateShipmentGridRows',
    'selectCreateShipmentGridRows',
  )
  const summaryWaitSection = getFunctionSection(
    'waitForCreateShipmentNextStep',
    'applyCreateShipmentIssueDate',
  )

  assert.match(packByScanRecoverySection, /page\.reload\(/)
  assert.match(packByScanRecoverySection, /page\.goto\(packByScanUrl/)
  assert.match(packByScanRecoverySection, /isRetryableInforNexusHttpStatus\(responseStatus\)/)
  assert.match(summaryRecoverySection, /page\.reload\(/)
  assert.match(summaryRecoverySection, /CREATE_SHIPMENT_SUMMARY_PAGE_RECOVERY_ATTEMPTS/)
  assert.match(summaryRecoverySection, /isCreateShipmentSummaryReady\(page\)/)
  assert.match(shipmentGridSection, /inspectInforNexusTransientGatewayPage\(page\)/)
  assert.match(createGridSection, /inspectInforNexusTransientGatewayPage\(page\)/)
  assert.match(summaryWaitSection, /buildInforNexusGatewayPageError/)
})

test('Create Shipment verifies and repairs required fields before Preview', () => {
  const processSection = getFunctionSection(
    'processCreateShipmentEquipmentId',
    'downloadCreateShipmentPreviewPdfSafely',
  )
  const invoiceSection = getFunctionSection(
    'applyCreateShipmentInvoiceNumber',
    'applyCreateShipmentShipmentDate',
  )
  const criticalFieldsSection = getFunctionSection(
    'verifyAndRepairCreateShipmentCriticalFields',
    'applyCreateShipmentDateByDateCode',
  )

  assert.match(serverSource, /const CREATE_SHIPMENT_CRITICAL_FIELD_FILL_ATTEMPTS = 3/)
  assert.match(processSection, /runStage\("critical-fields-verify"/)
  assert.match(processSection, /stageResult\.recovered = true/)
  assert.match(invoiceSection, /fillLocatorAndVerify/)
  assert.match(invoiceSection, /verifyLocatorValueStable/)
  assert.match(invoiceSection, /readCreateShipmentInputByLabel/)
  assert.match(criticalFieldsSection, /"Issue Date"/)
  assert.match(criticalFieldsSection, /"Invoice Number"/)
  assert.match(criticalFieldsSection, /"Origin Declaration"/)
  assert.match(criticalFieldsSection, /"Ex-Factory Date"/)
  assert.ok(
    processSection.indexOf('runStage("critical-fields-verify"')
      < processSection.indexOf('runStage("preview-open"'),
    'required-field verification must complete before Preview opens',
  )
})

test('Create Shipment keeps the browser badge populated throughout Preview PDF download', () => {
  const safeDownloadSection = getFunctionSection(
    'downloadCreateShipmentPreviewPdfSafely',
    'notifyCreateShipmentPreviewPdfProgress',
  )

  assert.match(serverSource, /phase: "preview-pdf-download"/)
  assert.match(serverSource, /"preview-pdf-download": 96/)
  assert.match(safeDownloadSection, /notifyCreateShipmentPreviewPdfProgress/)
  assert.match(safeDownloadSection, /\\u6b63\\u5728\\u4e0b\\u8f7d Preview PDF/)
  assert.match(safeDownloadSection, /Preview PDF \\u4e0b\\u8f7d\\u6210\\u529f/)
  assert.match(serverSource, /\\u6b63\\u5728\\u4f7f\\u7528 View PDF \\u5907\\u7528\\u65b9\\u5f0f/)
})

test('VENT and Xinlongtai skip an empty Shipment Scan retry but still continue all workbook rows into Create Shipment', () => {
  const shipmentPoSection = getFunctionSection(
    'processShipmentPoRow',
    'recoverShipmentPoAttempt',
  )

  assert.match(shipmentPoSection, /&& !isBusinessDataEmptyError\(error\)/)
  assert.match(serverSource, /const businessDataEmpty = isBusinessDataEmptyError\(normalizedError\)/)
  assert.match(serverSource, /业务数据为空，已跳过并继续下一个 PO/)
  assert.match(serverSource, /createShipmentBatches = collectCreateShipmentBatches\(poRows\)/)
  assert.doesNotMatch(serverSource, /const createShipmentSourceRows = poResults\.filter/)
  assert.match(
    serverSource,
    /const failedPoCount = poResults\.filter\(\(item\) => !item\.ok && !isBusinessDataEmptyResult\(item\)\)\.length/,
  )
  assert.match(serverSource, /业务数据为空：已跳过 \$\{businessDataEmptyPoCount\} 个 PO，并继续查询后续 PO/)
  assert.match(serverSource, /Create Shipment 业务数据为空：已跳过 \$\{businessDataEmptyCreateShipmentCount\} 个设备/)
  assert.match(serverSource, /业务数据为空（已跳过）/)
})

function getFunctionSection(startName, nextName) {
  const start = serverSource.indexOf(`async function ${startName}`)
  const end = serverSource.indexOf(`async function ${nextName}`, start + 1)
  assert.notEqual(start, -1, `${startName} must exist`)
  assert.notEqual(end, -1, `${nextName} must exist after ${startName}`)
  return serverSource.slice(start, end)
}
