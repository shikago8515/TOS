const assert = require('assert')
const path = require('path')
const { pathToFileURL } = require('url')
const test = require('node:test')

const moduleUrl = pathToFileURL(path.join(
  __dirname,
  '..',
  'automation-apps',
  'shipping-automation-demo',
  'xinlongtai-workbook-validation.mjs',
)).href

test('Xinlongtai workbook dates accept explicit business date formats', async () => {
  const { parseXinlongtaiBusinessDate } = await import(moduleUrl)

  assert.deepEqual(parseXinlongtaiBusinessDate('2026/7/10'), {
    year: 2026,
    month: 7,
    day: 10,
    normalized: '2026-07-10',
  })
  assert.equal(parseXinlongtaiBusinessDate('2026-7-10')?.normalized, '2026-07-10')
  assert.equal(parseXinlongtaiBusinessDate('7/10/2026')?.normalized, '2026-07-10')
  assert.equal(parseXinlongtaiBusinessDate('7/4/26')?.normalized, '2026-07-04')
  assert.equal(parseXinlongtaiBusinessDate('7/3/26')?.normalized, '2026-07-03')
  assert.equal(parseXinlongtaiBusinessDate('2026年7月10日')?.normalized, '2026-07-10')
})

test('Xinlongtai workbook dates reject numeric serials, text, and impossible dates', async () => {
  const { parseXinlongtaiBusinessDate } = await import(moduleUrl)

  assert.equal(parseXinlongtaiBusinessDate('46213'), null)
  assert.equal(parseXinlongtaiBusinessDate('not a date'), null)
  assert.equal(parseXinlongtaiBusinessDate('2026/2/30'), null)
  assert.equal(parseXinlongtaiBusinessDate('2/30/26'), null)
  assert.equal(parseXinlongtaiBusinessDate('46213/1/1'), null)
})

test('Xinlongtai workbook validation reports row, column, current value, and expected format', async () => {
  const { assertValidXinlongtaiWorkbookRows } = await import(moduleUrl)

  assert.throws(
    () => assertValidXinlongtaiWorkbookRows([
      { rowIndex: 2, issueDate: '46213' },
    ]),
    (error) => {
      assert.equal(error.statusCode, 400)
      assert.equal(error.code, 'XINLONGTAI_WORKBOOK_VALIDATION_FAILED')
      assert.match(error.message, /第 2 行/)
      assert.match(error.message, /PODD DATE/)
      assert.match(error.message, /46213/)
      assert.match(error.message, /2026\/7\/10/)
      assert.match(error.message, /7\/10\/26/)
      assert.match(error.message, /Infor Nexus 未执行/)
      return true
    },
  )
})

test('Xinlongtai formal execution keeps the pre-preflight date-only validation contract', async () => {
  const { assertValidXinlongtaiWorkbookRows } = await import(moduleUrl)

  assert.doesNotThrow(() => assertValidXinlongtaiWorkbookRows([
    {
      rowIndex: 2,
      poNo: '0902914688',
      issueDate: '8/31/26',
      changeEquipmentId: '',
      invoiceNumber: '',
    },
  ]))
})

test('Shipping workbook preflight blocks missing equipment and invoice values before the browser starts', async () => {
  const { assertValidShippingWorkbookRows } = await import(moduleUrl)

  assert.throws(
    () => assertValidShippingWorkbookRows([
      {
        rowIndex: 2,
        changeEquipmentId: '1144',
        poNo: '0902914688',
        cartons: '1',
        issueDate: '8/31/26',
        invoiceNumber: '10-08-26-1144',
      },
      {
        rowIndex: 3,
        changeEquipmentId: '',
        poNo: '0902914652',
        cartons: '2',
        issueDate: '8/31/26',
        invoiceNumber: '',
      },
    ], { automationId: 'shipping-automation' }),
    (error) => {
      assert.equal(error.statusCode, 400)
      assert.equal(error.code, 'SHIPPING_WORKBOOK_VALIDATION_FAILED')
      assert.equal(error.validation.rowCount, 2)
      assert.equal(error.validation.errorCount, 2)
      assert.match(error.message, /第 3 行.*change equipment ID.*不能为空/)
      assert.match(error.message, /第 3 行.*inv number.*不能为空/)
      assert.match(error.message, /任务尚未启动/)
      return true
    },
  )
})

test('Shipping workbook preflight accepts complete rows and returns a summary', async () => {
  const { assertValidShippingWorkbookRows } = await import(moduleUrl)
  const validation = assertValidShippingWorkbookRows([
    {
      rowIndex: 2,
      changeEquipmentId: '1144',
      poNo: '0902914688',
      cartons: '1',
      issueDate: '8/31/26',
      invoiceNumber: '10-08-26-1144',
    },
  ], { automationId: 'shipping-automation' })

  assert.equal(validation.ok, true)
  assert.equal(validation.rowCount, 1)
  assert.equal(validation.errorCount, 0)
})

test('YUEN TAI+XO accepts one invoice number for the whole equipment group', async () => {
  const { assertValidShippingWorkbookRows } = await import(moduleUrl)
  const validation = assertValidShippingWorkbookRows([
    {
      rowIndex: 2,
      changeEquipmentId: '1144',
      poNo: '0902914688',
      cartons: '1',
      issueDate: '8/31/26',
      invoiceNumber: '10-08-26-1144',
    },
    {
      rowIndex: 3,
      changeEquipmentId: '1144',
      poNo: '0902914652',
      cartons: '2',
      issueDate: '8/31/26',
      invoiceNumber: '',
    },
  ], { automationId: 'xinlongtai-shipping-automation' })

  assert.equal(validation.ok, true)
  assert.equal(validation.rowCount, 2)
  assert.equal(validation.errorCount, 0)
})

test('YUEN TAI+XO reports one group error when every invoice number is blank', async () => {
  const { assertValidShippingWorkbookRows } = await import(moduleUrl)

  assert.throws(
    () => assertValidShippingWorkbookRows([
      {
        rowIndex: 2,
        changeEquipmentId: '1144',
        poNo: '0902914688',
        cartons: '1',
        issueDate: '8/31/26',
        invoiceNumber: '',
      },
      {
        rowIndex: 3,
        changeEquipmentId: '1144',
        poNo: '0902914652',
        cartons: '2',
        issueDate: '8/31/26',
        invoiceNumber: '',
      },
    ], { automationId: 'xinlongtai-shipping-automation' }),
    (error) => {
      assert.equal(error.statusCode, 400)
      assert.equal(error.code, 'XINLONGTAI_WORKBOOK_VALIDATION_FAILED')
      assert.equal(error.validation.errorCount, 1)
      assert.match(error.message, /第 2 行.*inv number/)
      assert.match(error.message, /同一 change equipment ID 1144 组内至少填写一个/)
      return true
    },
  )
})

test('VENT still requires an invoice number on every row', async () => {
  const { assertValidShippingWorkbookRows } = await import(moduleUrl)

  assert.throws(
    () => assertValidShippingWorkbookRows([
      {
        rowIndex: 2,
        changeEquipmentId: '1144',
        poNo: '0902914688',
        cartons: '1',
        issueDate: '8/31/26',
        invoiceNumber: '10-08-26-1144',
      },
      {
        rowIndex: 3,
        changeEquipmentId: '1144',
        poNo: '0902914652',
        cartons: '2',
        issueDate: '8/31/26',
        invoiceNumber: '',
      },
    ], { automationId: 'shipping-automation' }),
    (error) => {
      assert.equal(error.validation.errorCount, 1)
      assert.match(error.message, /第 3 行.*inv number.*不能为空/)
      return true
    },
  )
})

test('YUEN TAI+XO still rejects different non-empty invoice numbers in one equipment group', async () => {
  const { assertValidShippingWorkbookRows } = await import(moduleUrl)

  assert.throws(
    () => assertValidShippingWorkbookRows([
      {
        rowIndex: 2,
        changeEquipmentId: '1144',
        poNo: '0902914688',
        cartons: '1',
        issueDate: '8/31/26',
        invoiceNumber: '10-08-26-1144',
      },
      {
        rowIndex: 3,
        changeEquipmentId: '1144',
        poNo: '0902914652',
        cartons: '2',
        issueDate: '8/31/26',
        invoiceNumber: 'DIFFERENT-INVOICE',
      },
    ], { automationId: 'xinlongtai-shipping-automation' }),
    (error) => {
      assert.equal(error.validation.errorCount, 1)
      assert.match(error.message, /与同一 change equipment ID 1144 的发票号/)
      return true
    },
  )
})
