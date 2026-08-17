# TOS Agent 用户化上传引导设计

日期：2026-08-17

## 目标

当用户描述需要处理 Excel/PDF、但尚未添加附件时，Agent 应使用自然中文提示用户通过页面上传文件，不得复述内部上下文字段或索要文件路径。

## 根因

`AgentOrchestrator` 会把公开上下文以 JSON 发送给模型，其中零附件状态表示为 `"attachments": []`。现有系统指令禁止泄露内部路径和凭据，但没有禁止模型复述 `attachments`、Attachment ID 等协议字段，也没有规定页面上传引导文案。本地模型因此把内部空数组和“文件路径”写进了用户可见追问。

## 设计

### 系统指令

在现有安全指令中增加以下约束：

- 上下文 JSON 仅供动作决策，不得复述字段名、原始 JSON 或 Attachment ID。
- 需要用户提供文件时，只能提示用户点击页面“添加文件”或把文件拖入页面。
- 不得索要本机路径、服务器路径，也不得要求用户粘贴文件内容代替上传。

### `ask_user` 动作说明

在 `ask_user.message` 的 JSON Schema description 中重复用户化输出边界，让本地小模型在生成动作参数时直接看到约束。保留当前 action、schema 和消息持久化契约，不增加输出后关键词替换。

### 保持不变

- 保留公开附件投影及 Attachment ID，确保有附件时只读工具仍能准确引用文件。
- 保留无附件时只暴露 `ask_user` 与 `respond` 的工具门禁。
- 不修改前端上传交互、API、Store 或执行状态机。
- 不对历史消息做重写。

## 测试

- 先增加失败测试，断言系统指令和 `ask_user.message` schema 同时包含用户化上传边界。
- 运行完整 Orchestrator 回归，确认有/无附件动作集合不变。
- 重启本地后端，使用 `qwen3.5:9b` 发送“我想识别excel”，确认回复不含 `attachments`、Attachment ID 或“文件路径”，并明确提示点击或拖入文件。

## 交付边界

改动仅保留在 `codex/jessca-local-agent-poc` 本地 worktree，不执行 `git add`、`commit`、`push`、`merge` 或部署。
