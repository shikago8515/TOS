# TOS Agent Empty-Input Tool Gating Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 无附件普通对话不再触发文件工具，并让页头文案在 Run 失败后立即收敛到失败状态。

**Architecture:** 后端在 `AgentOrchestrator` 构建模型动作工具时依据公开附件投影执行确定性门禁；无附件时完全不发布 `call_tool`。前端在每次成功应用 Thread 快照后，用固定的公开 Run 状态文案覆盖提交阶段临时文案。

**Tech Stack:** Python 3.13、Pydantic、`unittest`、Vue 3 Composition API、TypeScript、Vitest。

## Global Constraints

- 只修改当前修复所需的编排器、页面和对应测试，不重构 Registry、Service、API 或数据库。
- 有附件的只读分析、Jessca 计划、确认和执行流程必须保持现有契约。
- 错误文案只使用公开固定字符串，不显示工具原始错误、内部路径或模型信息。
- 不增加依赖。
- 不执行 `git add`、commit、push、merge、rebase 或部署；所有结果只保留在本地试验工作树。

---

### Task 1: 无附件动作工具门禁

**Files:**
- Modify: `tms-backend/tests/test_tos_agent_orchestrator.py`
- Modify: `tms-backend/modules/tos_agent/orchestrator.py:983-1011`

**Interfaces:**
- Consumes: `AgentContext.attachments: tuple[AgentAttachment, ...]` 与 `_jessca_action_mode(context) -> JesscaActionMode`。
- Produces: `_build_action_tools(...)` 在 `context.attachments == ()` 时只返回 `ask_user`、`respond`；有未知附件时仍返回 `call_tool`、`ask_user`、`respond`。

- [ ] **Step 1: 把现有空附件 schema 用例改成失败回归**

将 `test_uncertain_context_builds_read_only_schema_without_execution_plan` 收敛为：

```python
def test_context_without_attachments_exposes_only_question_and_response_actions(self) -> None:
    model = _ScriptedModel((_reply("respond", arguments={"message": "我可以回答问题。"}),))

    outcome = self._orchestrator(model).run(self.context, self.events.append)

    self.assertEqual("responded", outcome.status)
    self.assertEqual({"ask_user", "respond"}, self._tool_names(model))
    self.assertEqual(0, self.read_only_call_count)
```

保留既有 `test_uncertain_context_keeps_read_only_exploration_without_plan_tool`，它使用一份 `unknown` 附件证明有附件场景仍公开 `call_tool`。

- [ ] **Step 2: 运行单测并确认 RED**

Run:

```powershell
cd tms-backend
python -W error -m unittest tests.test_tos_agent_orchestrator.TosAgentOrchestratorTest.test_context_without_attachments_exposes_only_question_and_response_actions -v
```

Expected: FAIL，实际工具名集合额外包含 `call_tool`。

- [ ] **Step 3: 实现最小门禁**

在 `_build_action_tools()` 中把只读工具条件改为：

```python
if context.attachments and action_mode == "explore" and read_only_specs:
    tools.append(...)
```

不改 `_jessca_action_mode()`、Registry 或修复预算。

- [ ] **Step 4: 修正既有只读工具测试的前置条件**

凡是测试明确要调用 `call_tool`，必须使用 `_context_with_document_types({ATTACHMENT_ID: "unknown"})` 或与断言匹配的附件上下文，而不是空附件 `self.context`。只调整测试上下文，不放宽生产门禁、不删除原断言。

- [ ] **Step 5: 运行后端 GREEN**

Run:

```powershell
cd tms-backend
python -W error -m unittest tests.test_tos_agent_orchestrator -v
python -W error -m unittest tests.test_tos_agent_orchestrator tests.test_tos_agent_tool_registry tests.test_tos_agent_service tests.test_tos_agent_api -v
python -m compileall modules\tos_agent api\tos_agent_api.py
```

Expected: 全部 PASS；仅既有 Windows symlink 权限用例可保持条件 skip。

---

### Task 2: Run 快照驱动页头状态文案

**Files:**
- Modify: `tms-frontend/src/pages/tos-agent/tosAgentPage.component.test.ts`
- Modify: `tms-frontend/src/pages/tos-agent/TosAgentPage.vue:281-292`

**Interfaces:**
- Consumes: `AgentTaskRun.status: TaskRunStatus` 与 `applyThread(nextThread: AgentThread): void`。
- Produces: `syncRunStatusMessage(run: AgentTaskRun | null): void`，在快照应用成功后更新 `connectionStatus`；无 Run 时不覆盖事件连接状态。

- [ ] **Step 1: 写提交后失败快照的页面 RED**

在 lifecycle 测试中加入：

```typescript
it('replaces the analyzing copy when the accepted run refreshes as failed', async () => {
  apiMocks.createAgentThread.mockResolvedValueOnce(threadFixture(null))
  apiMocks.getAgentThread.mockResolvedValueOnce(threadFixture(runFixture('failed')))
  mount(TosAgentPage)
  await waitUntil(() => eventStreamMocks.openAgentEventStream.mock.calls.length === 1, 'SSE did not open')

  setTextArea(
    document.querySelector('[aria-label="任务目标"]') as HTMLTextAreaElement,
    '你能做什么',
  )
  await flushUi()
  click(document.querySelector('[aria-label="发送消息"]') as Element)
  await waitUntil(() => apiMocks.getAgentThread.mock.calls.length === 1, 'failed Run did not refresh')
  await flushUi()

  expect(document.body.textContent).toContain('Agent 分析或执行失败')
  expect(document.body.textContent).not.toContain('请求已接受，Agent 正在分析')
})
```

- [ ] **Step 2: 运行页面测试并确认 RED**

Run:

```powershell
cd tms-frontend
npx vitest run src/pages/tos-agent/tosAgentPage.component.test.ts -t "replaces the analyzing copy"
```

Expected: FAIL，页面仍包含“请求已接受，Agent 正在分析”。

- [ ] **Step 3: 实现固定状态映射并在快照边界调用**

在 `TosAgentPage.vue` 定义完整映射：

```typescript
const RUN_STATUS_MESSAGES: Record<TaskRunStatus, string> = {
  analyzing: '请求已接受，Agent 正在分析',
  needs_input: 'Agent 等待你补充信息',
  awaiting_confirmation: '计划已生成，等待确认',
  running: '计划已确认，正在执行',
  succeeded: '任务已完成',
  failed: 'Agent 分析或执行失败',
  interrupted: '任务已中断',
  cancelled: '任务已取消',
}

function syncRunStatusMessage(run: AgentTaskRun | null): void {
  if (run) connectionStatus.value = RUN_STATUS_MESSAGES[run.status]
}
```

在 `applyThread()` 完成 `pageState` 更新后调用 `syncRunStatusMessage(nextRun)`。不要在纯 SSE timeline reducer 中提前写状态，避免未刷新快照时显示未经确认的终态。

- [ ] **Step 4: 增加分析中保护断言并运行前端 GREEN**

同一页面测试追加或复用提交测试，确认 `analyzing` 快照仍显示“请求已接受，Agent 正在分析”。然后运行：

```powershell
cd tms-frontend
npx vitest run src/pages/tos-agent/tosAgentPage.component.test.ts src/pages/tos-agent/tosAgentPageController.test.ts
npm run test
npm run lint
npm run typecheck
npm run build
```

Expected: 全部 PASS；仅仓库既有 Sophia router injection stderr 与 Rollup/chunk warnings 可保留。

---

### Task 3: 真实模型复验与本地交付

**Files:**
- Modify: `.superpowers/sdd/2026-08-14-tos-supervised-agent-workspace/task-9-report.md`
- Modify: local ignored Agent report if an existing backend report already records orchestrator repair rounds

**Interfaces:**
- Consumes: 已运行的本地后端 `127.0.0.1:8000` 与前端 `127.0.0.1:5174/#/agent`。
- Produces: 不含 `classify_business_files` 工具卡的无附件能力问答证据，以及本地验证记录。

- [ ] **Step 1: 重启本地后端以加载 Python 改动**

停止当前 `8000` 后端进程后，使用原有本地 Agent 环境变量和启动命令重新运行；不要改变模型地址、模型名或数据目录。确认：

```powershell
Invoke-RestMethod -Uri 'http://127.0.0.1:8000/' -TimeoutSec 5
```

返回当前后端版本。

- [ ] **Step 2: 在真实页面复验无附件能力问答**

在新 Thread 中不添加文件，发送“你能做什么”。验收：

- Run 进入 `responded` 或 `needs_input`，不得为 `failed`。
- 工具调用区不出现 `classify_business_files`、Excel/PDF 检查或其它文件工具。
- 页头不残留与 Run 状态冲突的“正在分析”。

- [ ] **Step 3: 运行边界与文件质量检查**

Run:

```powershell
node scripts/engineering/frontend-direct-fetch-boundary.test.mjs
git diff --check
git status --short --branch
```

另对本计划涉及的 Python、Vue、TypeScript、Markdown 文件检查 UTF-8、BOM、NUL、末尾换行、尾随空白和 merge marker。

- [ ] **Step 4: 更新本地报告并保留工作树**

记录 RED→GREEN、测试计数、真实模型结果和既有无关 warning。确认未运行任何 Git/Gitea 写操作，工作树继续保留在：

`D:\project\TOS-main\.worktrees\jessca-local-agent-poc`
