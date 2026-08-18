# TOS Agent 回答与提交状态优化 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让 TOS Agent 以安全、简洁的业务风展示回答，并移除输入区误导性的上传百分比进度条。

**Architecture:** 后端在 `SYSTEM_INSTRUCTION` 约束模型只生成面向用户的自然中文回答，并在公开 `ask_user`/`respond` 消息边界拒绝内部动作名和已注册工具名，同时保留现有动作协议与安全检查。前端以一个纯 TypeScript 展示模型将原始消息转换为段落和列表项；Vue 只使用文本插值渲染该结构，不改变 Store 或 API 中保存的原始内容。

**Tech Stack:** Vue 3、TypeScript、Vitest、FastAPI/Python、unittest。

## Global Constraints

- 不改变动作协议、工具 schema、执行确认状态机、API 响应结构或原始消息存储。
- 用户可见回答不得出现动作名、工具名、内部路径、凭据、模型地址或隐藏推理。
- 不使用 `v-html`、HTML 解析、Markdown 依赖或新增第三方依赖。
- 上传请求仍接收进度回调，但前端不再保存或展示百分比。
- 提交期间按钮显示“发送中…”，并保持禁用以防重复提交。
- 未经用户明确要求，不执行 `git add`、`commit`、`push` 或部署。

---

### Task 1: 建立安全消息展示模型

**Files:**
- Create: `tms-frontend/src/pages/tos-agent/tosAgentMessagePresentation.ts`
- Test: `tms-frontend/src/pages/tos-agent/tosAgentMessagePresentation.test.ts`

**Interfaces:**
- Produces: `presentAgentMessage(content: string): readonly AgentMessageBlock[]`。
- Produces: `AgentMessageBlock = { readonly kind: 'paragraph' | 'list'; readonly items: readonly string[] }`。
- Consumes: 原始 `AgentMessage.content` 字符串，不修改其来源对象。

- [ ] **Step 1: 写出失败的展示模型测试**

```ts
expect(presentAgentMessage('结论：已识别。\\n\\n**下一步**\\n1. 上传参考表\n2、确认字段\n- 等待结果'))
  .toEqual([
    { kind: 'paragraph', items: ['结论：已识别。'] },
    { kind: 'paragraph', items: ['下一步'] },
    { kind: 'list', items: ['上传参考表', '确认字段', '等待结果'] },
  ])
```

- [ ] **Step 2: 运行测试确认失败**

Run: `cd tms-frontend && npm run test -- src/pages/tos-agent/tosAgentMessagePresentation.test.ts`
Expected: FAIL，原因是展示模型模块尚不存在。

- [ ] **Step 3: 最小实现展示模型**

```ts
export function presentAgentMessage(content: string): readonly AgentMessageBlock[] {
  const normalized = content.replace(/\\\\r?\\\\n/g, '\\n').replace(/\\r\\n?/g, '\\n')
  // 以空行分段，逐行识别 1.、1、-、*，并删除成对 ** 与反引号。
}
```

- [ ] **Step 4: 运行展示模型测试确认通过**

Run: `cd tms-frontend && npm run test -- src/pages/tos-agent/tosAgentMessagePresentation.test.ts`
Expected: PASS。

### Task 2: 将对话区改为安全结构化渲染

**Files:**
- Modify: `tms-frontend/src/pages/tos-agent/components/AgentConversationPane.vue`
- Modify: `tms-frontend/src/pages/tos-agent/tos-agent.scss`
- Modify: `tms-frontend/src/pages/tos-agent/tosAgentPage.component.test.ts`

**Interfaces:**
- Consumes: `presentAgentMessage(message.content)` 返回的 `AgentMessageBlock[]`。
- Produces: 每条消息的段落或 `ul > li`，全部使用 Vue 文本插值。

- [ ] **Step 1: 写出失败的组件行为测试**

```ts
const message = messageFixture('assistant', '结论：完成。\\n\\n**下一步**\n1. 下载结果\n2. 核对字段')
mount(AgentConversationPane, { messages: [message], attachments: [], threadId, run: null })
expect(document.querySelectorAll('.agent-message__content li')).toHaveLength(2)
expect(document.body.textContent).toContain('结论：完成。')
expect(document.body.textContent).not.toContain('**下一步**')
```

- [ ] **Step 2: 运行组件测试确认失败**

Run: `cd tms-frontend && npm run test -- src/pages/tos-agent/tosAgentPage.component.test.ts`
Expected: FAIL，因为对话区仍只渲染单个 `<p>`。

- [ ] **Step 3: 最小实现结构化模板与样式**

```vue
<div class="agent-message__content">
  <template v-for="block in presentAgentMessage(message.content)" :key="blockKey(block)">
    <p v-if="block.kind === 'paragraph'">{{ block.items[0] }}</p>
    <ul v-else><li v-for="item in block.items" :key="item">{{ item }}</li></ul>
  </template>
</div>
```

- [ ] **Step 4: 运行组件测试确认通过**

Run: `cd tms-frontend && npm run test -- src/pages/tos-agent/tosAgentPage.component.test.ts`
Expected: PASS。

### Task 3: 删除可见上传百分比并保留防重复提交

**Files:**
- Modify: `tms-frontend/src/pages/tos-agent/components/AgentComposer.vue`
- Modify: `tms-frontend/src/pages/tos-agent/TosAgentPage.vue`
- Modify: `tms-frontend/src/pages/tos-agent/tos-agent.scss`
- Modify: `tms-frontend/src/pages/tos-agent/tosAgentPage.component.test.ts`

**Interfaces:**
- Consumes: `submitAgentMessage(..., onUploadProgress)` 既有 API；回调改为 no-op。
- Produces: `AgentComposer` 仅接收 `submitting` 状态，提交期间显示“发送中…”。

- [ ] **Step 1: 写出失败的提交状态测试**

```ts
expect(document.querySelector('[role="progressbar"]')).toBeNull()
expect((document.querySelector('.agent-composer__send') as HTMLButtonElement).textContent)
  .toContain('发送中…')
expect((document.querySelector('.agent-composer__send') as HTMLButtonElement).disabled).toBe(true)
```

- [ ] **Step 2: 运行组件测试确认失败**

Run: `cd tms-frontend && npm run test -- src/pages/tos-agent/tosAgentPage.component.test.ts`
Expected: FAIL，当前按钮文案为“提交中…”且存在进度条。

- [ ] **Step 3: 最小实现状态收敛**

```ts
await submitAgentMessage(activeThread.threadId, payload.content, payload.files, () => {})
```

移除 `uploadProgress` prop、`ref`、复位逻辑和 `.agent-composer__progress` 样式；保持 `busy` 由 `submitting` 计算。

- [ ] **Step 4: 运行组件测试确认通过**

Run: `cd tms-frontend && npm run test -- src/pages/tos-agent/tosAgentPage.component.test.ts`
Expected: PASS。

### Task 4: 收紧后端用户可见回答指令

**Files:**
- Modify: `tms-backend/modules/tos_agent/orchestrator.py`
- Modify: `tms-backend/tests/test_tos_agent_orchestrator.py`

**Interfaces:**
- Consumes: `SYSTEM_INSTRUCTION` 作为每次模型调用的 system message。
- Produces: 明确的结论优先、自然中文澄清、内部术语不外显、真实换行及非 Markdown 粗体约束；运行时拒绝包含内部动作名或已注册工具名的公开消息。

- [ ] **Step 1: 写出失败的系统指令契约测试**

```py
system_message = model.calls[0][0][0]
self.assertIn("先给出结论", system_message.content)
self.assertIn("不得在用户可见回答中出现 ask_user、respond、plan_execution", system_message.content)
self.assertIn("使用真实换行", system_message.content)
```

并覆盖 `respond` 或 `ask_user` 的用户可见 `message` / `options` 含 `ask_user`、`respond`、`plan_execution` 或已注册工具名时，返回固定安全失败且不回显原文。

- [ ] **Step 2: 运行后端专项测试确认失败**

Run: `cd tms-backend && python -m unittest tests.test_tos_agent_orchestrator.TosAgentOrchestratorTests.test_system_instruction_requires_concise_public_answers -v`
Expected: FAIL，因为当前系统指令未包含上述用户可见回答约束。

- [ ] **Step 3: 最小扩展 `SYSTEM_INSTRUCTION`**

```py
用户可见回答先给结论；简单问题用一至两句，复杂问题最多二至五条要点。
不得在用户可见回答中出现 ask_user、respond、plan_execution、动作名、工具名、内部路径、凭据、模型地址或隐藏推理。
需要补充信息时，用自然中文说明缺少什么和下一步；使用真实换行，不使用字面量 \\n 或 Markdown 粗体表达结构。
```

- [ ] **Step 4: 运行后端专项测试确认通过**

Run: `cd tms-backend && python -m unittest tests.test_tos_agent_orchestrator -v`
Expected: PASS。

### Task 5: 完整验证与交付检查

**Files:**
- Verify: 上述全部改动与现有设计文档。

- [ ] **Step 1: 运行前端 TOS Agent 专项测试**

Run: `cd tms-frontend && npm run test -- src/pages/tos-agent`
Expected: PASS。

- [ ] **Step 2: 运行前端静态检查和构建**

Run: `cd tms-frontend && npm run lint && npm run typecheck && npm run build`
Expected: 全部 exit code 0。

- [ ] **Step 3: 运行后端 orchestrator 专项测试**

Run: `cd tms-backend && python -m unittest tests.test_tos_agent_orchestrator -v`
Expected: PASS。

- [ ] **Step 4: 检查最终 diff 与验收标准**

Run: `git diff --check; git status --short`
Expected: 无空白错误；变更仅限规格、计划和本功能所需前后端文件。
