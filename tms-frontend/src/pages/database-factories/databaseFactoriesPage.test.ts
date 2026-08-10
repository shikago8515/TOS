// @vitest-environment jsdom

import { createApp, nextTick, type App } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const apiMocks = vi.hoisted(() => ({
  createOcFactory: vi.fn(),
  listOcFactories: vi.fn(),
  setOcFactoryActive: vi.fn(),
  updateOcFactory: vi.fn(),
}))

const elementMocks = vi.hoisted(() => ({
  message: {
    error: vi.fn(),
    success: vi.fn(),
    warning: vi.fn(),
  },
  messageBox: {
    confirm: vi.fn(),
  },
}))

vi.mock('../../features/oc/ocApi', () => apiMocks)
vi.mock('element-plus', async () => {
  const actual = await vi.importActual<typeof import('element-plus')>('element-plus')
  return {
    ...actual,
    ElMessage: elementMocks.message,
    ElMessageBox: elementMocks.messageBox,
  }
})

import ElementPlus from 'element-plus'

import type { OcFactoryRecord } from '../../features/oc/ocTypes'
import DatabaseFactoriesPage from './DatabaseFactoriesPage.vue'

interface Deferred<T> {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (reason?: unknown) => void
}

class ResizeObserverStub {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise
    reject = rejectPromise
  })
  return { promise, resolve, reject }
}

function factory(
  factoryCode: string,
  factoryName: string,
  isActive = true,
): OcFactoryRecord {
  return {
    factory_code: factoryCode,
    factory_name: factoryName,
    is_active: isActive,
    updated_at: '2026-08-10T08:00:00+08:00',
  }
}

async function flushUi(): Promise<void> {
  await Promise.resolve()
  await nextTick()
  await new Promise((resolve) => window.setTimeout(resolve, 0))
  await nextTick()
}

async function waitUntil(assertion: () => boolean, message: string): Promise<void> {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (assertion()) return
    await flushUi()
  }
  throw new Error(`${message}: ${document.body.textContent ?? ''}`)
}

function setInput(input: HTMLInputElement, value: string): void {
  input.value = value
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

function click(element: Element): void {
  element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
}

function submit(form: HTMLFormElement): void {
  form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
}

async function mountPage(): Promise<void> {
  const root = document.createElement('div')
  root.id = 'app'
  document.body.append(root)
  mountedApp = createApp(DatabaseFactoriesPage)
  mountedApp.use(ElementPlus)
  mountedApp.mount(root)
  await flushUi()
}

let mountedApp: App<Element> | null = null

beforeEach(() => {
  document.body.innerHTML = ''
  vi.stubGlobal('ResizeObserver', ResizeObserverStub)
  vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }))
  apiMocks.createOcFactory.mockReset().mockResolvedValue(factory('F003', 'Created Factory'))
  apiMocks.listOcFactories.mockReset().mockResolvedValue([])
  apiMocks.setOcFactoryActive.mockReset().mockResolvedValue(factory('F001', 'Factory One', false))
  apiMocks.updateOcFactory.mockReset().mockResolvedValue(factory('F001', 'Renamed Factory'))
  elementMocks.message.error.mockReset()
  elementMocks.message.success.mockReset()
  elementMocks.message.warning.mockReset()
  elementMocks.messageBox.confirm.mockReset().mockResolvedValue(undefined)
})

afterEach(() => {
  mountedApp?.unmount()
  mountedApp = null
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

describe('DatabaseFactoriesPage behavior', () => {
  it('keeps the newest search result when an older request resolves last', async () => {
    const olderRequest = deferred<OcFactoryRecord[]>()
    const newerRequest = deferred<OcFactoryRecord[]>()
    apiMocks.listOcFactories
      .mockImplementationOnce(() => olderRequest.promise)
      .mockImplementationOnce(() => newerRequest.promise)

    await mountPage()

    const searchInput = document.querySelector<HTMLInputElement>('form[role="search"] input')
    const searchForm = document.querySelector<HTMLFormElement>('form[role="search"]')
    expect(searchInput).not.toBeNull()
    expect(searchForm).not.toBeNull()
    setInput(searchInput as HTMLInputElement, 'new factory')
    submit(searchForm as HTMLFormElement)
    expect(apiMocks.listOcFactories).toHaveBeenCalledTimes(2)

    newerRequest.resolve([factory('NEW', 'Newest Result')])
    await flushUi()
    expect(document.body.textContent).toContain('Newest Result')

    olderRequest.resolve([factory('OLD', 'Stale Result')])
    await flushUi()
    expect(document.body.textContent).toContain('Newest Result')
    expect(document.body.textContent).not.toContain('Stale Result')
  })

  it('starts a refresh after create even while an older list request is pending', async () => {
    const pendingRefresh = deferred<OcFactoryRecord[]>()
    const mutationRefresh = deferred<OcFactoryRecord[]>()
    apiMocks.listOcFactories
      .mockResolvedValueOnce([factory('F001', 'Original Factory')])
      .mockImplementationOnce(() => pendingRefresh.promise)
      .mockImplementationOnce(() => mutationRefresh.promise)

    await mountPage()
    click(document.querySelector('[aria-label="刷新工厂列表"]') as Element)
    expect(apiMocks.listOcFactories).toHaveBeenCalledTimes(2)

    click(document.querySelector('[aria-label="新增工厂"]') as Element)
    await flushUi()
    setInput(document.querySelector<HTMLInputElement>('[aria-label="Factory Code"]') as HTMLInputElement, 'f003')
    setInput(document.querySelector<HTMLInputElement>('[aria-label="Factory Name"]') as HTMLInputElement, 'Created Factory')
    submit(document.querySelector<HTMLFormElement>('#factory-form') as HTMLFormElement)

    await waitUntil(
      () => apiMocks.listOcFactories.mock.calls.length === 3,
      'mutation refresh did not start while the older request was pending',
    )
    mutationRefresh.resolve([factory('F003', 'Created Factory')])
    await flushUi()
    pendingRefresh.resolve([factory('F001', 'Stale Original')])
    await flushUi()

    expect(document.body.textContent).toContain('Created Factory')
    expect(document.body.textContent).not.toContain('Stale Original')
  })

  it('enforces API lengths and trimmed rules before sending normalized create data', async () => {
    apiMocks.createOcFactory.mockRejectedValueOnce(new Error('duplicate factory'))
    await mountPage()

    const searchInput = document.querySelector<HTMLInputElement>('form[role="search"] input')
    expect(searchInput?.maxLength).toBe(128)
    click(document.querySelector('[aria-label="新增工厂"]') as Element)
    await flushUi()

    const codeInput = document.querySelector<HTMLInputElement>('[aria-label="Factory Code"]') as HTMLInputElement
    const nameInput = document.querySelector<HTMLInputElement>('[aria-label="Factory Name"]') as HTMLInputElement
    const factoryForm = document.querySelector<HTMLFormElement>('#factory-form') as HTMLFormElement
    expect(codeInput.maxLength).toBe(32)
    expect(nameInput.maxLength).toBe(128)

    setInput(codeInput, '   ')
    setInput(nameInput, 'Valid Factory')
    submit(factoryForm)
    await flushUi()
    expect(apiMocks.createOcFactory).not.toHaveBeenCalled()

    setInput(codeInput, 'X'.repeat(33))
    submit(factoryForm)
    await flushUi()
    expect(apiMocks.createOcFactory).not.toHaveBeenCalled()

    setInput(codeInput, 'AB12')
    setInput(nameInput, 'N'.repeat(129))
    submit(factoryForm)
    await flushUi()
    expect(apiMocks.createOcFactory).not.toHaveBeenCalled()

    setInput(codeInput, ' ab12 ')
    setInput(nameInput, ' Factory Name ')
    submit(factoryForm)
    await waitUntil(
      () => apiMocks.createOcFactory.mock.calls.length === 1,
      'valid form did not call create API',
    )
    expect(apiMocks.createOcFactory).toHaveBeenCalledWith({
      factory_code: 'AB12',
      factory_name: 'Factory Name',
    })
    expect(elementMocks.message.error).toHaveBeenCalled()
    expect(document.querySelector('.el-dialog')).not.toBeNull()
  })

  it('keeps the active state after deactivation is cancelled or the API fails', async () => {
    apiMocks.listOcFactories.mockResolvedValueOnce([factory('F001', 'Factory One')])
    elementMocks.messageBox.confirm.mockRejectedValueOnce('cancel').mockResolvedValueOnce(undefined)
    apiMocks.setOcFactoryActive.mockRejectedValueOnce(new Error('status update failed'))
    await mountPage()

    const visibleSwitch = document.querySelector('.oc-status-cell .el-switch') as Element
    const switchInput = document.querySelector<HTMLInputElement>('.oc-status-cell input[role="switch"]') as HTMLInputElement
    click(visibleSwitch)
    await flushUi()
    expect(apiMocks.setOcFactoryActive).not.toHaveBeenCalled()
    expect(switchInput.getAttribute('aria-checked')).toBe('true')

    click(visibleSwitch)
    await waitUntil(
      () => apiMocks.setOcFactoryActive.mock.calls.length === 1,
      'status API was not called after confirmation',
    )
    await flushUi()
    expect(switchInput.getAttribute('aria-checked')).toBe('true')
    expect(elementMocks.message.error).toHaveBeenCalled()
  })
})
