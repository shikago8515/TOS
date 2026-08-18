# TOS Agent User-Facing Upload Guidance Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 防止 TOS Agent 在零附件追问中复述内部上下文字段或索要文件路径，并统一引导用户通过页面添加文件。

**Architecture:** 保留现有公开上下文 JSON 和动作协议，在模型决策入口的系统指令与 `ask_user.message` schema 中增加一致的用户化输出边界。通过 Orchestrator 单元测试锁定提示词契约，再用本地 `qwen3.5:9b` 验证小模型实际遵守。

**Tech Stack:** Python 3.13、Pydantic、`unittest`、FastAPI/Uvicorn、Ollama `qwen3.5:9b`

## Global Constraints

- 仅修改 Orchestrator 提示词与对应测试，不修改前端、API、Store 或执行状态机。
- 保留有附件时的 Attachment ID 和只读工具调用能力。
- 用户可见追问不得出现 `attachments`、原始上下文 JSON 或 Attachment ID。
- 需要文件时只提示点击页面“添加文件”或把文件拖入页面，不索要本机/服务器路径，不要求粘贴文件内容。
- 仅保留在 `codex/jessca-local-agent-poc` 本地 worktree；不得执行 Git 写操作、上传、合并或部署。

---

### Task 1: 锁定模型上传引导契约

**Files:**
- Modify: `tms-backend/tests/test_tos_agent_orchestrator.py`
- Modify: `tms-backend/modules/tos_agent/orchestrator.py`

**Interfaces:**
- Consumes: `AgentOrchestrator.run(context: AgentContext, emit: EventEmitter) -> OrchestratorOutcome`、`_ScriptedModel.calls`
- Produces: 系统指令与 `ask_user.message` JSON Schema description 的固定用户化上传边界

- [ ] **Step 1: 写入失败测试**

在 `TosAgentOrchestratorTest` 新增：

```python
def test_no_attachment_prompt_uses_ui_upload_guidance_without_internal_protocol_terms(self) -> None:
    model = _ScriptedModel(
        (_reply("ask_user", arguments={"message": "请点击添加文件或把文件拖入页面。"}),)
    )

    outcome = self._orchestrator(model).run(self.context, self.events.append)

    self.assertEqual("needs_input", outcome.status)
    messages, tools = model.calls[0]
    system_instruction = messages[0].content
    ask_user = next(
        tool["function"]
        for tool in tools
        if tool["function"]["name"] == "ask_user"
    )
    message_schema = ask_user["parameters"]["properties"]["message"]
    prompt_contract = system_instruction + str(message_schema.get("description", ""))
    for required_copy in (
        "不得复述上下文字段名",
        "添加文件",
        "拖入页面",
        "不得索要本机或服务器文件路径",
        "不得要求用户粘贴文件内容",
    ):
        self.assertIn(required_copy, prompt_contract)
```

- [ ] **Step 2: 运行测试确认 RED**

Run:

```powershell
cd tms-backend
D:\python313\python.exe -W error -m unittest tests.test_tos_agent_orchestrator.TosAgentOrchestratorTest.test_no_attachment_prompt_uses_ui_upload_guidance_without_internal_protocol_terms -v
```

Expected: FAIL，至少缺少“不得复述上下文字段名”及页面上传引导约束。

- [ ] **Step 3: 最小修改系统指令与 schema**

将 `SYSTEM_INSTRUCTION` 追加：

```python
"上下文 JSON 仅供动作决策，不得复述上下文字段名、原始 JSON 或 Attachment ID。\n"
"需要用户提供文件时，只能提示点击页面“添加文件”或把文件拖入页面；"
"不得索要本机或服务器文件路径，不得要求用户粘贴文件内容。"
```

并给 `ask_user.message` schema 增加同义 `description`：

```python
"description": (
    "面向用户的自然中文。不得复述上下文字段名、原始 JSON 或 Attachment ID；"
    "需要文件时只提示点击页面“添加文件”或把文件拖入页面；"
    "不得索要本机或服务器文件路径，不得要求用户粘贴文件内容。"
),
```

- [ ] **Step 4: 运行聚焦测试确认 GREEN**

重复 Step 2 命令，Expected: PASS。

- [ ] **Step 5: 运行完整编排器回归**

```powershell
cd tms-backend
D:\python313\python.exe -W error -m unittest tests.test_tos_agent_orchestrator -v
```

Expected: 全部通过；无附件仍只暴露 `ask_user`/`respond`，有附件工具路径保持原行为。

---

### Task 2: 联合回归与真实本地模型复验

**Files:**
- Modify: `.superpowers/sdd/2026-08-14-tos-supervised-agent-workspace/empty-input-tool-gating-report.md`

**Interfaces:**
- Consumes: 运行中的本地前端 `http://127.0.0.1:5174/#/agent`、后端 `http://127.0.0.1:8000`、Ollama `<OLLAMA_BASE_URL>`
- Produces: 可重复的自动化与真实模型验证证据

- [ ] **Step 1: 运行后端联合回归与编译检查**

```powershell
cd tms-backend
D:\python313\python.exe -W error -m unittest -q tests.test_tos_agent_orchestrator tests.test_tos_agent_tool_registry tests.test_tos_agent_service tests.test_tos_agent_api
D:\python313\python.exe -m compileall modules\tos_agent api\tos_agent_api.py
```

Expected: 联合测试与 compileall 退出码均为 0；Windows symlink 权限跳过可保留记录。

- [ ] **Step 2: 使用原本地配置重启后端**

保持以下本地配置，不写入仓库：

```powershell
$env:TOS_AGENT_ENABLED='true'
$env:TOS_AGENT_BASE_URL='<OLLAMA_BASE_URL>'
$env:TOS_AGENT_MODEL='qwen3.5:9b'
$env:TMS_BACKEND_DATA_DIR='D:\project\TOS-main\.worktrees\jessca-local-agent-poc\tms-backend\data\tos-agent\manual-preview'
D:\python313\python.exe -m uvicorn main:app --host 127.0.0.1 --port 8000
```

- [ ] **Step 3: 真实浏览器验证零附件追问**

在独立 Playwright 会话中新建 Thread，零附件发送“我想识别excel”。验证：

```text
Run status: needs_input 或 responded
Attachment count: 0
Tool call count: 0
回复不含: attachments / attachment_id / Attachment ID / 文件路径
回复包含: 添加文件 或 拖入页面
```

- [ ] **Step 4: 更新本地报告并检查范围**

在报告中追加 RED、GREEN、联合回归与真实模型结果；随后运行：

```powershell
git diff --check
git status --short --branch
```

对本计划涉及的 Python/Markdown 文件额外检查 UTF-8、BOM、NUL、末尾换行和行尾空白。确认没有执行 `git add`、`commit`、`push`、`merge` 或部署。
