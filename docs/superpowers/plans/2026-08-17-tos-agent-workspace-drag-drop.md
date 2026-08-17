# TOS Agent 全会话区拖拽添加文件 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让用户把 Excel/PDF 放到 TOS Agent 整个中间会话卡片的任意位置即可添加附件，并获得稳定的拖入高亮反馈。

**Architecture:** `TosAgentPage.vue` 拥有完整会话卡片，因此负责页面级拖拽生命周期和遮罩；`AgentComposer.vue` 继续拥有唯一的附件追加与校验逻辑，并通过受控公开方法接收页面转交的原始 `File[]`。父级使用捕获阶段处理 `drop`，仅对文件拖放停止传播，既避免底部横条重复处理，也保留文本拖放的浏览器默认行为。

**Tech Stack:** Vue 3 Composition API、TypeScript、Vitest/jsdom、现有 SCSS 设计变量、Vite。

## Global Constraints

- 仅支持 `.xls`、`.xlsx`、`.xlsm`、`.pdf`；最多 20 个文件，继续复用 `validateComposerFiles()`。
- 拖入阶段不读取或上传文件；只有点击“发送”才执行现有上传流程。
- 忙碌状态、非文件拖拽、空 `DataTransfer`、目录项和卸载后的事件不得改变附件、草稿或确认状态。
- 不修改后端、导航、Agent 状态机、模型规划或业务执行逻辑。
- 当前改动仅用于本机实验分支；禁止 `git add`、`commit`、`push`、`merge`、部署或上传 Gitea。

---

## File Map

- Modify: `tms-frontend/src/pages/tos-agent/components/AgentComposer.vue` — 暴露唯一的 `addFiles(files: readonly File[]): void` 附件接收入口，内部校验逻辑保持不变。
- Modify: `tms-frontend/src/pages/tos-agent/TosAgentPage.vue` — 管理全会话卡片拖拽状态、转交文件并在禁用/卸载时清理状态。
- Modify: `tms-frontend/src/pages/tos-agent/tos-agent.scss` — 增加拖入激活边框和覆盖卡片的提示遮罩。
- Modify: `tms-frontend/src/pages/tos-agent/tosAgentPage.component.test.ts` — 先锁定失败行为，再覆盖合法放置、生命周期、忙碌状态和既有校验。
- Update: `.superpowers/sdd/2026-08-14-tos-supervised-agent-workspace/task-9-report.md` — 记录本轮 RED/GREEN 与验证结果；该目录已忽略且不进入 Git。

### Task 1: 全会话区拖放生命周期与统一附件入口

**Files:**
- Modify: `tms-frontend/src/pages/tos-agent/components/AgentComposer.vue`
- Modify: `tms-frontend/src/pages/tos-agent/TosAgentPage.vue`
- Modify: `tms-frontend/src/pages/tos-agent/tos-agent.scss`
- Test: `tms-frontend/src/pages/tos-agent/tosAgentPage.component.test.ts`

**Interfaces:**
- Consumes: `validateComposerFiles(files: readonly File[]): string`、现有 `composerDisabled`、现有 `composerFiles`。
- Produces: `ComposerExpose.addFiles(files: readonly File[]): void`；页面内部 `handleWorkspaceDragEnter(event: DragEvent)`、`handleWorkspaceDragOver(event: DragEvent)`、`handleWorkspaceDragLeave(event: DragEvent)`、`handleWorkspaceDrop(event: DragEvent)`、`clearWorkspaceDragState()`。

- [ ] **Step 1: 新增页面级失败测试，证明现有会话卡片不接收文件**

在测试工具区补充可构造 `dataTransfer.types` 的事件助手：

```ts
function dispatchFileDrag(
  element: Element,
  type: 'dragenter' | 'dragover' | 'dragleave' | 'drop',
  files: readonly File[] = [],
  types: readonly string[] = ['Files'],
): Event {
  const event = new Event(type, { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'dataTransfer', {
    value: {
      files,
      types,
      dropEffect: 'none',
    },
  })
  element.dispatchEvent(event)
  return event
}
```

在 `TosAgentPage` 测试组新增：

```ts
it('accepts files dropped anywhere on the conversation card with stable visual feedback', async () => {
  apiMocks.createAgentThread.mockResolvedValueOnce(threadFixture(null))
  mount(TosAgentPage)
  await waitUntil(() => eventStreamMocks.openAgentEventStream.mock.calls.length === 1, 'SSE did not open')

  const surface = document.querySelector('.tos-agent-workspace__conversation') as Element
  const invoice = new File(['invoice'], 'invoice.xlsx')
  dispatchFileDrag(surface, 'dragenter', [invoice])
  await flushUi()
  expect(document.body.textContent).toContain('松开即可添加文件')

  dispatchFileDrag(surface, 'drop', [invoice])
  await flushUi()
  expect(document.body.textContent).toContain('invoice.xlsx')
  expect(document.body.textContent).not.toContain('松开即可添加文件')
})
```

- [ ] **Step 2: 运行聚焦测试并确认 RED**

Run:

```powershell
cd tms-frontend
npx vitest run src/pages/tos-agent/tosAgentPage.component.test.ts -t "accepts files dropped anywhere"
```

Expected: FAIL；会话卡片没有拖拽处理，页面不出现“松开即可添加文件”，也不出现 `invoice.xlsx`。

- [ ] **Step 3: 暴露 Composer 唯一附件接收入口**

保持现有 `addFiles` 私有实现不变，只扩展公开接口：

```ts
defineExpose({
  focusFileInput: () => fileInput.value?.focus(),
  addFiles: (files: readonly File[]) => addFiles(files),
})
```

并在 `TosAgentPage.vue` 对齐类型：

```ts
interface ComposerExpose {
  focusFileInput: () => void
  addFiles: (files: readonly File[]) => void
}
```

- [ ] **Step 4: 实现页面级拖拽状态与转交**

在 `TosAgentPage.vue` 添加状态和固定助手：

```ts
const workspaceDragActive = ref(false)
let workspaceDragDepth = 0

function isFileDrag(event: DragEvent): boolean {
  const transfer = event.dataTransfer
  return Boolean(
    transfer
    && (transfer.files.length > 0 || Array.from(transfer.types).includes('Files')),
  )
}

function clearWorkspaceDragState(): void {
  workspaceDragDepth = 0
  workspaceDragActive.value = false
}

function handleWorkspaceDragEnter(event: DragEvent): void {
  if (disposed || composerDisabled.value || !isFileDrag(event)) return
  event.preventDefault()
  workspaceDragDepth += 1
  workspaceDragActive.value = true
}

function handleWorkspaceDragOver(event: DragEvent): void {
  if (disposed || composerDisabled.value || !isFileDrag(event)) return
  event.preventDefault()
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
}

function handleWorkspaceDragLeave(event: DragEvent): void {
  if (!workspaceDragActive.value) return
  event.preventDefault()
  workspaceDragDepth = Math.max(0, workspaceDragDepth - 1)
  if (workspaceDragDepth === 0) workspaceDragActive.value = false
}

function handleWorkspaceDrop(event: DragEvent): void {
  event.preventDefault()
  clearWorkspaceDragState()
  if (disposed || composerDisabled.value || !isFileDrag(event)) return
  composer.value?.addFiles(Array.from(event.dataTransfer?.files ?? []))
}
```

模板把整个会话卡片设为捕获阶段放置目标，并增加只读遮罩：

```vue
<section
  class="tos-agent-workspace__conversation"
  :class="{ 'tos-agent-workspace__conversation--drag-active': workspaceDragActive }"
  @dragenter="handleWorkspaceDragEnter"
  @dragover="handleWorkspaceDragOver"
  @dragleave="handleWorkspaceDragLeave"
  @drop.capture="handleWorkspaceDrop"
>
  <div
    v-if="workspaceDragActive"
    class="tos-agent-workspace__drop-overlay"
    role="status"
    aria-live="polite"
  >
    松开即可添加文件
  </div>
```

把 Vue import 扩展为 `computed, onBeforeUnmount, onMounted, ref, watch`，并增加对称生命周期收口：

```ts
watch(composerDisabled, (disabled) => {
  if (disabled) clearWorkspaceDragState()
})

function handleWindowDragFinished(): void {
  clearWorkspaceDragState()
}

onMounted(() => {
  window.addEventListener('resize', updateViewportWidth)
  window.addEventListener('drop', handleWindowDragFinished, true)
  window.addEventListener('dragend', handleWindowDragFinished, true)
  void restoreOrCreateThread()
})

onBeforeUnmount(() => {
  disposed = true
  initialRequestId += 1
  mutationRequestId += 1
  clearWorkspaceDragState()
  window.removeEventListener('resize', updateViewportWidth)
  window.removeEventListener('drop', handleWindowDragFinished, true)
  window.removeEventListener('dragend', handleWindowDragFinished, true)
  snapshotCoordinator.dispose()
  closeEventStream?.()
  closeEventStream = null
  invalidateConfirmation(currentRun.value)
})
```

用上述完整回调替换文件中既有的两个生命周期回调，不创建第二套生命周期。父级捕获处理器仅在确认是文件拖放后调用 `stopPropagation()`，避免底部横条再次追加同一批文件，同时不吞掉文本拖放。

- [ ] **Step 5: 增加遮罩样式**

在现有 `.tos-agent-workspace__conversation` 样式附近添加：

```scss
.tos-agent-workspace__conversation { position: relative; }
.tos-agent-workspace__conversation--drag-active { border-color: var(--agent-accent); }
.tos-agent-workspace__drop-overlay {
  position: absolute;
  z-index: 8;
  inset: 10px;
  display: grid;
  place-items: center;
  color: var(--agent-accent);
  font-weight: 700;
  background: rgba(236, 253, 245, .92);
  border: 2px dashed var(--agent-accent);
  border-radius: 16px;
  pointer-events: none;
}
html.dark .tos-agent-workspace__drop-overlay { background: rgba(6, 78, 59, .9); }
```

- [ ] **Step 6: 运行聚焦测试并确认 GREEN**

Run:

```powershell
cd tms-frontend
npx vitest run src/pages/tos-agent/tosAgentPage.component.test.ts -t "accepts files dropped anywhere"
```

Expected: PASS；拖入显示遮罩，放置后保留原始 `File` 并显示文件名，遮罩消失。

- [ ] **Step 7: 先补生命周期与边界 RED 测试**

新增独立测试覆盖：

```ts
it('keeps drag feedback stable across children and clears it on final leave', async () => {
  apiMocks.createAgentThread.mockResolvedValueOnce(threadFixture(null))
  mount(TosAgentPage)
  await waitUntil(() => eventStreamMocks.openAgentEventStream.mock.calls.length === 1, 'SSE did not open')

  const surface = document.querySelector('.tos-agent-workspace__conversation') as Element
  const child = document.querySelector('[aria-label="任务目标"]') as Element
  dispatchFileDrag(surface, 'dragenter')
  dispatchFileDrag(child, 'dragenter')
  dispatchFileDrag(child, 'dragleave')
  await flushUi()
  expect(document.body.textContent).toContain('松开即可添加文件')

  dispatchFileDrag(surface, 'dragleave')
  await flushUi()
  expect(document.body.textContent).not.toContain('松开即可添加文件')

  dispatchFileDrag(surface, 'dragenter')
  window.dispatchEvent(new Event('dragend'))
  await flushUi()
  expect(document.body.textContent).not.toContain('松开即可添加文件')
})

it('ignores non-file and busy workspace drops', async () => {
  const accepted = deferred<{ messageId: string; runId: string; status: TaskRunStatus }>()
  apiMocks.createAgentThread.mockResolvedValueOnce(threadFixture(null))
  apiMocks.submitAgentMessage.mockImplementationOnce(() => accepted.promise)
  mount(TosAgentPage)
  await waitUntil(() => eventStreamMocks.openAgentEventStream.mock.calls.length === 1, 'SSE did not open')

  const surface = document.querySelector('.tos-agent-workspace__conversation') as Element
  dispatchFileDrag(surface, 'dragenter', [], ['text/plain'])
  dispatchFileDrag(surface, 'drop', [], ['text/plain'])
  expect(document.body.textContent).not.toContain('松开即可添加文件')

  setTextArea(
    document.querySelector('[aria-label="任务目标"]') as HTMLTextAreaElement,
    '保持提交进行中',
  )
  click(document.querySelector('[aria-label="发送消息"]') as Element)
  await waitUntil(() => apiMocks.submitAgentMessage.mock.calls.length === 1, 'submit did not start')
  dispatchFileDrag(surface, 'dragenter', [new File(['busy'], 'busy.xlsx')])
  dispatchFileDrag(surface, 'drop', [new File(['busy'], 'busy.xlsx')])
  await flushUi()
  expect(document.body.textContent).not.toContain('busy.xlsx')
  expect(document.body.textContent).not.toContain('松开即可添加文件')
})

it('routes workspace drops through existing duplicate and twenty-file validation', async () => {
  apiMocks.createAgentThread.mockResolvedValueOnce(threadFixture(null))
  mount(TosAgentPage)
  await waitUntil(() => eventStreamMocks.openAgentEventStream.mock.calls.length === 1, 'SSE did not open')

  const surface = document.querySelector('.tos-agent-workspace__conversation') as Element
  dispatchFileDrag(surface, 'drop', [new File(['one'], 'invoice.xlsx')])
  await flushUi()
  dispatchFileDrag(surface, 'drop', [new File(['two'], 'INVOICE.xlsx')])
  await flushUi()
  expect(document.body.textContent).toContain('文件名不能重复')

  click(document.querySelector('[aria-label="移除 invoice.xlsx"]') as Element)
  dispatchFileDrag(
    surface,
    'drop',
    Array.from({ length: 21 }, (_, index) => new File(['x'], `${index}.xlsx`)),
  )
  await flushUi()
  expect(document.body.textContent).toContain('一次最多添加 20 个文件')
})
```

Run:

```powershell
cd tms-frontend
npx vitest run src/pages/tos-agent/tosAgentPage.component.test.ts -t "drag feedback|workspace drops"
```

Expected: 新测试在未补齐计数、busy 清理或统一转交时按对应断言 FAIL，已有测试保持 PASS。

- [ ] **Step 8: 只补足边界所需最小实现并确认 GREEN**

按 Step 4 的 `workspaceDragDepth`、`watch(composerDisabled, ...)`、`onBeforeUnmount` 清理和 `ComposerExpose.addFiles` 统一入口完成实现，不复制 `validateComposerFiles()`。

Run:

```powershell
cd tms-frontend
npx vitest run src/pages/tos-agent/tosAgentPage.component.test.ts
```

Expected: Agent 页面组件专项全部 PASS，且无 Vue warning、未处理 Promise 或 jsdom 错误。

### Task 2: 完整回归、真实页面验收与本地报告

**Files:**
- Verify: `tms-frontend/src/pages/tos-agent/**`
- Update: `.superpowers/sdd/2026-08-14-tos-supervised-agent-workspace/task-9-report.md`

**Interfaces:**
- Consumes: Task 1 的全会话区拖拽行为。
- Produces: 可复核的测试、构建、真实页面和文件范围证据。

- [ ] **Step 1: 运行前端自动化门禁**

Run:

```powershell
cd tms-frontend
npm run test
npm run lint
npm run typecheck
npm run build
```

Expected: 所有命令 exit 0；允许报告既有的构建体积或 PURE 注释 warning，但不得出现新增测试、类型、lint 或构建失败。

- [ ] **Step 2: 运行直连边界检查**

Run:

```powershell
node scripts/engineering/frontend-direct-fetch-boundary.test.mjs
```

Expected: 2/2 PASS；本次改动未增加直接 `fetch`。

- [ ] **Step 3: 在现有本地页面做真实浏览器验证**

打开 `http://127.0.0.1:5174/#/agent`，验证：

1. 把 `D:\project\TMS报表自动化设计\jessca报表自动化\VENT 测试箱单发票\0460.xls` 拖入会话卡片上半部，拖入时显示遮罩，松开后出现文件标签。
2. 把 `参考文件-VENT.xlsx` 拖入输入区附近，仍能添加。
3. 拖入不支持文件时显示固定格式错误且附件列表不变化。
4. 删除文件后标签消失；点击“添加文件”仍能打开选择入口。
5. 不点击“发送”，不向后端上传验证文件。

- [ ] **Step 4: 检查改动范围与文本质量**

Run:

```powershell
git status --short --branch
git diff --check -- tms-frontend/src/pages/tos-agent/components/AgentComposer.vue tms-frontend/src/pages/tos-agent/TosAgentPage.vue tms-frontend/src/pages/tos-agent/tos-agent.scss tms-frontend/src/pages/tos-agent/tosAgentPage.component.test.ts
```

Expected: 本轮产品改动仅在四个允许文件；无尾随空白或冲突标记；保留工作树中所有既有改动。

- [ ] **Step 5: 追加本地任务报告**

在忽略的 Task 9 报告中记录：根因、RED 失败断言、GREEN 行为、专项/全量/lint/typecheck/build/直连边界结果、真实页面检查结果，以及“未执行 Git 写入或 Gitea 操作”。

- [ ] **Step 6: 保持本地实验状态**

不执行提交或上传命令；继续保留当前本地分支、运行中的前后端和用户已有工作树改动。
