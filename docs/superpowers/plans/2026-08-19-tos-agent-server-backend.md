# TOS Agent 统一使用服务器后端 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让本地 Vite、Electron 和服务器网页中的 TOS Agent 全部使用服务器 backend target，不再依赖本地 Ollama 或本地 Agent feature flag。

**Architecture:** 在 TOS Agent 前端模块内建立唯一的 `tosAgentBackendTarget: BackendTarget = 'remote'`，JSON、multipart、SSE、确认、取消和下载全部引用它。服务器不可用时沿用安全错误处理并禁止回退本地；后端状态机和安全门禁保持不变。

**Tech Stack:** Vue 3、TypeScript、Vite、Vitest、现有 `backendClient`、FastAPI 服务器 Agent API。

## Global Constraints

- 用户已接受 Agent 对话、Excel/PDF 附件、会话历史和结果文件发送并保存到服务器。
- 不安装或打包 Ollama，不下载 `qwen3.5:9b` 或其他本地模型。
- 不修改用户环境变量、本机私有配置、服务器后端代码、数据库 schema 或产品版本。
- 不修改 Agent 状态机、Tool Registry、附件安全检查或人工确认门禁。
- 服务器失败时不得回退本地后端，同一会话的全部请求必须使用同一 target。
- 不新增依赖，不做无关重构。
- 未经用户明确授权，不执行 `git add`、`git commit`、`push`、`merge` 或发布。

---

## File Structure

- Create: `tms-frontend/src/pages/tos-agent/tosAgentBackend.ts` — TOS Agent backend target 的唯一来源。
- Modify: `tms-frontend/src/pages/tos-agent/tosAgentApi.ts` — JSON、multipart、确认、取消和下载统一使用该 target。
- Modify: `tms-frontend/src/pages/tos-agent/tosAgentApi.test.ts` — 锁定全部 API 调用的远程 target。
- Modify: `tms-frontend/src/pages/tos-agent/tosAgentEventStream.ts` — SSE 使用同一远程 target。
- Modify: `tms-frontend/src/pages/tos-agent/tosAgentEventStream.test.ts` — 锁定 SSE 远程 URL 构建。
- Modify: `tms-frontend/src/pages/tos-agent/TosAgentPage.vue` — 使用服务器语义的连接状态文案。
- Modify: `tms-frontend/src/pages/tos-agent/tosAgentPage.component.test.ts` — 锁定初始及失败状态文案。
- Modify: `AGENTS.md` — 更新 TOS Agent 运行与 Hybrid 路由硬规则。
- Modify: `README.md` — 更新产品入口说明。
- Modify: `docs/development-hybrid-backend.md` — 将 `/api/agent/*` 移入服务器后端分流。
- Modify: `docs/engineering-entrypoints.md` — 区分日常客户端使用与本地后端专项评估。
- Modify: `tms-frontend/README.md` — 更新前端 Agent 数据流和隐私说明。
- Modify: `tms-backend/README.md` — 说明服务器运行是日常客户端主路径，本地 flag 仅用于专项验证。

### Task 1: 统一 Agent API 与 SSE 的 backend target

**Files:**
- Create: `tms-frontend/src/pages/tos-agent/tosAgentBackend.ts`
- Modify: `tms-frontend/src/pages/tos-agent/tosAgentApi.ts`
- Modify: `tms-frontend/src/pages/tos-agent/tosAgentApi.test.ts`
- Modify: `tms-frontend/src/pages/tos-agent/tosAgentEventStream.ts`
- Modify: `tms-frontend/src/pages/tos-agent/tosAgentEventStream.test.ts`

**Interfaces:**
- Consumes: `BackendTarget`、`requestBackendJson`、`postFormData`、`buildBackendDownloadUrl`、`buildBackendEventStreamUrl`。
- Produces: `export const tosAgentBackendTarget: BackendTarget`，值固定为 `'remote'`。

- [ ] **Step 1: 先把 API 测试期望改为服务器 target**

将 `tosAgentApi.test.ts` 中测试标题里的 `local` 改为 `server` 或 `remote`，并把所有请求期望中的：

```ts
backendTarget: 'local',
```

改为：

```ts
backendTarget: 'remote',
```

Artifact 下载断言改为：

```ts
expect(buildBackendDownloadUrl).toHaveBeenCalledWith(
  '/api/agent/artifacts/artifact%2Fid/download',
  'remote',
)
```

保留 `requireRuntimeVersion: true`、URL 编码、multipart 内容和 confirmation token 消费断言不变。

- [ ] **Step 2: 把 SSE 测试期望改为服务器 target**

在 `tosAgentEventStream.test.ts` 的 `beforeEach` 中使用服务器 URL：

```ts
vi.mocked(buildBackendEventStreamUrl).mockResolvedValue(
  'http://218.240.184.58/tos/desktop-api/api/agent/threads/thread/events',
)
```

把第一个测试重命名为 `uses a remote encoded stream URL...`，并断言：

```ts
expect(buildBackendEventStreamUrl).toHaveBeenCalledWith(
  '/api/agent/threads/thread%2Fid/events',
  'remote',
)
expect(source?.url).toBe(
  'http://218.240.184.58/tos/desktop-api/api/agent/threads/thread/events?after_event_id=7',
)
```

- [ ] **Step 3: 运行专项测试并确认 RED**

Run:

```powershell
cd tms-frontend
npx vitest run src/pages/tos-agent/tosAgentApi.test.ts src/pages/tos-agent/tosAgentEventStream.test.ts
```

Expected: FAIL；失败应明确显示实际 `backendTarget` 仍为 `local`，不是测试语法、mock 或导入错误。

- [ ] **Step 4: 创建唯一 target 常量**

创建 `tosAgentBackend.ts`：

```ts
import type { BackendTarget } from '../../shared/api/backendClient'

export const tosAgentBackendTarget: BackendTarget = 'remote'
```

- [ ] **Step 5: API 全部引用唯一 target**

在 `tosAgentApi.ts` 导入：

```ts
import { tosAgentBackendTarget } from './tosAgentBackend'
```

把现有请求选项改名并改为：

```ts
const agentRequestOptions = {
  backendTarget: tosAgentBackendTarget,
  requireRuntimeVersion: true,
}
```

所有 `...localAgentRequestOptions` 改为 `...agentRequestOptions`。Artifact 下载改为：

```ts
return buildBackendDownloadUrl(
  `${agentApiPath}/artifacts/${encodeURIComponent(artifactId)}/download`,
  tosAgentBackendTarget,
)
```

- [ ] **Step 6: SSE 引用同一 target**

在 `tosAgentEventStream.ts` 导入：

```ts
import { tosAgentBackendTarget } from './tosAgentBackend'
```

调用改为：

```ts
streamUrl = await buildBackendEventStreamUrl(
  `/api/agent/threads/${encodeURIComponent(threadId)}/events`,
  tosAgentBackendTarget,
)
```

- [ ] **Step 7: 运行专项测试并确认 GREEN**

Run:

```powershell
cd tms-frontend
npx vitest run src/pages/tos-agent/tosAgentApi.test.ts src/pages/tos-agent/tosAgentEventStream.test.ts
```

Expected: 两个测试文件全部 PASS，无新增 stderr 或未处理 Promise rejection。

- [ ] **Step 8: 建立未提交检查点**

Run:

```powershell
git status --short
git diff --check
```

Expected: 只出现本任务文件和已确认的规格/计划文档；`git diff --check` 无输出。不得执行 `git add` 或 `commit`。

### Task 2: 更新服务器语义的连接状态文案

**Files:**
- Modify: `tms-frontend/src/pages/tos-agent/TosAgentPage.vue`
- Modify: `tms-frontend/src/pages/tos-agent/tosAgentPage.component.test.ts`

**Interfaces:**
- Consumes: `TosAgentPage.vue` 现有 `connectionStatus` 展示和初始化错误路径。
- Produces: 初始文案 `正在连接 TOS Agent`；初始化失败文案 `服务器 Agent 暂不可用`。

- [ ] **Step 1: 新增初始连接文案失败测试**

在 `describe('TosAgentPage', ...)` 内增加：

```ts
it('uses server-aware copy while the initial Agent connection is pending', async () => {
  const pendingThread = deferred<AgentThread>()
  apiMocks.createAgentThread.mockImplementationOnce(() => pendingThread.promise)

  mount(TosAgentPage)
  await flushUi()

  expect(document.body.textContent).toContain('正在连接 TOS Agent')
  expect(document.body.textContent).not.toContain('正在连接本地 Agent')
})
```

不 resolve `pendingThread`；`afterEach` 卸载组件后，现有 disposed/request-id 防护必须保证没有晚到状态写入。

- [ ] **Step 2: 新增服务器连接失败文案失败测试**

```ts
it('shows a server Agent unavailable status when initialization fails', async () => {
  apiMocks.createAgentThread.mockRejectedValueOnce(new Error('TOS Agent 当前不可用，请稍后重试。'))

  mount(TosAgentPage)
  await waitUntil(
    () => document.body.textContent?.includes('服务器 Agent 暂不可用') === true,
    'server Agent unavailable status was not shown',
  )

  expect(document.body.textContent).not.toContain('本地 Agent 暂不可用')
})
```

- [ ] **Step 3: 运行文案测试并确认 RED**

Run:

```powershell
cd tms-frontend
npx vitest run src/pages/tos-agent/tosAgentPage.component.test.ts -t "server-aware|server Agent unavailable"
```

Expected: 两个测试均 FAIL，实际页面仍包含旧的“本地 Agent”文案。

- [ ] **Step 4: 实施最小文案修改**

在 `TosAgentPage.vue` 中仅替换：

```ts
const connectionStatus = ref('正在连接 TOS Agent')
```

以及初始化异常分支：

```ts
connectionStatus.value = '服务器 Agent 暂不可用'
```

不修改其他 Run 状态、错误白名单或恢复逻辑。

- [ ] **Step 5: 运行组件测试并确认 GREEN**

Run:

```powershell
cd tms-frontend
npx vitest run src/pages/tos-agent/tosAgentPage.component.test.ts
```

Expected: 该组件测试文件全部 PASS。

- [ ] **Step 6: 搜索旧运行文案**

Run:

```powershell
Select-String -Path 'tms-frontend/src/pages/tos-agent/*.vue','tms-frontend/src/pages/tos-agent/**/*.vue','tms-frontend/src/pages/tos-agent/*.ts' -Pattern '正在连接本地 Agent|本地 Agent 暂不可用'
```

Expected: 无匹配。测试名称或历史设计文档中的解释文字不属于生产 UI 搜索范围。

### Task 3: 同步规则与说明文档

**Files:**
- Modify: `AGENTS.md`
- Modify: `README.md`
- Modify: `docs/development-hybrid-backend.md`
- Modify: `docs/engineering-entrypoints.md`
- Modify: `tms-frontend/README.md`
- Modify: `tms-backend/README.md`

**Interfaces:**
- Consumes: Task 1 已确定的 `remote` target 行为。
- Produces: 不再声称 Hybrid Agent 必须访问本地后端的当前权威说明。

- [ ] **Step 1: 更新项目硬规则**

把 `AGENTS.md` 的 TOS Agent 模块边界改为：

```markdown
2. 后端 API prefix 是 `/api/agent/*`，接口位于 `tms-backend/api/tos_agent_api.py`，配置、状态存储、文件识别、模型网关、编排器、工具注册和 Jessca adapter 位于 `tms-backend/modules/tos_agent/`。后端 runtime 继续由 `TOS_AGENT_ENABLED=true` 显式启用；日常 Vite、Electron 和服务器网页客户端统一使用已配置的服务器 Agent 后端，本地 runtime 只用于受控专项验证。
```

并把 Hybrid 边界改为：

```markdown
5. 真实模型地址、私有模型覆盖值、账号、凭据、场景清单、业务附件路径和评估报告不得写入仓库、日志或提交信息；运行数据继续放在 `TMS_BACKEND_DATA_DIR/tos-agent`。Hybrid、Electron 和服务器网页中的 Agent JSON、上传、SSE、确认和结果下载必须统一使用服务器后端，不得把同一会话拆分到本地与服务器后端。
```

- [ ] **Step 2: 更新 Hybrid 分流说明**

在 `docs/development-hybrid-backend.md`：

- 将 `/api/agent/*` 从“本地后端”清单移动到“服务器后端”清单；
- 删除日常使用前设置 `$env:TOS_AGENT_ENABLED='true'` 的步骤；
- 写明本地 Vite、Electron 和服务器网页统一使用服务器 Agent；
- 写明对话、附件、会话和结果会发送并保存到服务器；
- 保留“同一会话不能拆分”和真实模型配置不得写入仓库的安全边界；
- 明确本地 Agent runtime 只用于 `docs/engineering-entrypoints.md` 中的专项评估。

- [ ] **Step 3: 更新工程入口说明**

将 `docs/engineering-entrypoints.md` 的标题改为：

```markdown
## TOS Agent 服务器客户端与本地专项评估
```

在现有本地评估命令前增加：

```markdown
日常 Vite、Electron 和服务器网页客户端统一使用服务器 `/api/agent/*`，不要求本机安装模型或设置 `TOS_AGENT_ENABLED`。以下环境变量和命令只用于开发者显式启动本地 Agent runtime 做模型兼容性与 evaluator 专项验证。
```

保留本地 evaluator 命令和私有配置约束，不把其描述为日常前端启动前置条件。

- [ ] **Step 4: 更新根目录和子项目 README**

在 `README.md` 把“默认关闭的本地 validation 功能”改为“客户端统一使用服务器后端的受监督 Agent；后端 runtime 仍通过显式 feature flag 管理”。

在 `tms-frontend/README.md`：

- 标题改为 `## TOS Agent 服务器工作台`；
- 把“页面通过本地 `/api/agent/*`”改为“页面统一通过服务器 `/api/agent/*`”；
- 增加对话、附件、会话历史和结果文件保存到服务器的说明；
- 把“后端未启用、模型不可用”改为“服务器 Agent 不可用”时使用原 `/#/jessca` 确定性流程。

在 `tms-backend/README.md`：

- 模块表名称由 `TOS Agent local validation` 改为 `TOS Agent`；
- 标题改为 `## TOS Agent 运行与本地专项验证`；
- 说明服务器 runtime 是日常客户端主路径，本地 flag 只用于受控专项验证；
- 保留 feature flag 默认关闭、环境变量、API 契约、安全门禁和 evaluator 命令。

- [ ] **Step 5: 检查文档漂移和格式**

Run:

```powershell
git grep -n -I -E "Agent.*本地|本地.*Agent|/api/agent|TOS_AGENT_ENABLED" -- AGENTS.md README.md docs/development-hybrid-backend.md docs/engineering-entrypoints.md tms-frontend/README.md tms-backend/README.md
git diff --check
```

Expected: `TOS_AGENT_ENABLED` 只出现在本地 runtime/专项评估说明中；日常 Hybrid 路由描述全部指向服务器；`git diff --check` 无输出。

### Task 4: 全面验证与浏览器冒烟

**Files:**
- Verify only; no new production files.

**Interfaces:**
- Consumes: Tasks 1-3 的前端和文档改动。
- Produces: 自动化检查、真实服务器连通性和本地浏览器端到端证据。

- [ ] **Step 1: 运行 TOS Agent 前端专项**

Run:

```powershell
cd tms-frontend
npm run test -- src/pages/tos-agent src/shared/api/backendClient.test.ts src/domain/moduleCatalog.test.ts src/app/router.test.ts
```

Expected: 全部 PASS；无新增未处理异常。

- [ ] **Step 2: 运行静态检查**

Run:

```powershell
cd tms-frontend
npm run lint
npm run typecheck
```

Expected: 两个命令均 exit code 0。

- [ ] **Step 3: 预览并执行变更检查集**

Run:

```powershell
cd D:\project\TOS-main
npm run check:changed:dry-run
npm run check:changed
```

Expected: 规划器覆盖前端 lint、typecheck、相关测试和文档 whitespace；全部 exit code 0。若规划器建议更高层检查，按输出执行，不降低门禁。

- [ ] **Step 4: 核对实时服务器 CORS 与 API**

对 `http://127.0.0.1:5174` Origin 发送只读 GET/OPTIONS，确认：

- `/tos/desktop-api/api/agent/threads?limit=1` 返回 `HTTP 200`；
- `Access-Control-Allow-Origin` 为 `http://127.0.0.1:5174`；
- OPTIONS 允许 `POST` 和 `content-type`。

不得在输出中打印完整会话内容、附件名或服务器内部配置。

- [ ] **Step 5: 运行本地浏览器冒烟**

使用项目 Playwright 流程打开：

```text
http://127.0.0.1:5174/#/agent
```

验证：

1. 历史会话列表能从服务器加载；
2. 页面不出现“本地 Agent 暂不可用”；
3. 清除测试浏览器的 `tos:agent:last-thread-id` 后创建一个新 Thread；
4. 发送纯文本合成消息“请简要说明你能提供哪些帮助，不执行任何业务工具”；
5. SSE 收到状态更新，页面最终进入非 busy 状态；
6. 刷新页面后恢复同一服务器 Thread；
7. 不上传真实业务附件，不领取或提交执行确认，不执行 Jessca 写工具；
8. 记录 console/network 错误，只忽略能够证明与本任务无关的既有 favicon 404。

- [ ] **Step 6: 最终质量检查**

Run:

```powershell
git diff --check
git status --short --branch
```

Expected: 工作区只包含本计划声明的文件；无未预期生成物、凭据、真实附件、运行报告或版本文件。保持未提交，等待用户决定是否提交、上传或合并。
