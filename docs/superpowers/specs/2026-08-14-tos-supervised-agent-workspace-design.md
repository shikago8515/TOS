# TOS 受监督 Agent 工作台设计

## 1. 背景与问题

现有 `Jessca Agent 试点` 已验证本机 FastAPI、内网 Ollama、计划冻结、人工确认和现有 Jessca 处理模块可以形成安全闭环，但当前产品形态仍是“固定上传表单 + 模型生成一次计划”。它存在以下根本问题：

1. 用户必须先判断发票、参考表和 TC INV 应放入哪个上传框，模型没有真正承担输入理解。
2. 模型只生成一次计划，不会根据工具观察结果持续追问、纠错或修订计划。
3. 页面复用 Excel 处理壳，交互重心仍是表单和按钮，不像持续工作的 Agent。
4. 工具只有 Jessca 单一路径，页面又位于 Jessica 分组，无法自然扩展为全 TOS 能力入口。
5. 文件预检只确认扩展名和基础元数据，Packing List 可能被当作 TC INV 进入执行阶段。
6. 业务执行失败只显示通用错误，用户看不到具体文件、失败步骤和恢复方式。

本设计把试点升级为工具驱动的受监督 TOS Agent。它不是聊天外观改版，而是引入可重复的 Agent 决策循环、强类型 Tool Registry、持续会话、混合文件理解、一次人工确认和可恢复执行状态。

## 2. 已确认决策

- 产品定位：通用 `TOS Agent`，Jessca 是第一个接入的业务工具，不是页面身份。
- 导航位置：`通用工具 → AI 助手 → TOS Agent`。
- 页面布局：中间为对话区，右侧为执行面板，左侧保留 TOS 全局导航。
- 输入方式：自然语言和混合附件共用对话输入框，不再提供固定业务上传框。
- 自主程度：受监督 Agent。只读分析可自主执行，真正业务处理前统一确认一次。
- 第一阶段亮点：自动区分 Invoice、Reference、Packing List、TC INV 和未知文件。
- 技术路线：现有 Vue 3、FastAPI、SQLite 和内网 Ollama；不引入 Dify、LangGraph 或新服务。
- 运行边界：仅当前开发者本机测试，不上传 Gitea、不合并 `main`、不部署服务器。

## 3. 业务目标与成功标准

用户只需要描述目标并提交混合文件，Agent 应完成：

1. 理解用户目标。
2. 检查和分类文件。
3. 自主调用受控只读工具补充证据。
4. 对不确定类型或缺失材料发起明确追问。
5. 选择合适的 TOS 工具并生成可读计划。
6. 在用户统一确认后调用确定性业务模块。
7. 实时展示步骤、工具、错误和产物。
8. 处理完成后支持在同一对话中继续追问。

第一阶段是否成功，不以页面是否像聊天工具为标准，而以 Agent 是否能在工具观察结果驱动下正确追问、纠错、选择工具和安全执行为标准。

## 4. 明确不做的范围

- 第一阶段不接入 Jane、Jason、Sophia 等其他执行工具。
- 不做多 Agent 协作、知识库、向量检索或长期用户画像。
- 不允许模型直接访问 Shell、数据库、任意文件路径、浏览器或外部网站。
- 不让模型替代 Jessca 的价格判断、Excel/PDF 解析和结果生成规则。
- 不展示模型隐藏推理过程，只展示安全的决策摘要和工具证据。
- 不做服务器部署、多人共享、登录权限和跨设备同步。
- 不删除或改变原 `/api/jessca/process` 契约和原 Jessca 页面。

## 5. 产品与导航设计

### 5.1 导航

新增通用工具分类：

```text
通用工具
└─ AI 助手
   └─ TOS Agent
```

模块目录使用通用标识：

- module id：`tos-agent`
- route name：`tos-agent`
- canonical path：`/agent`
- 中文标题：`TOS Agent`
- group：`general-tools`
- category：新增 `ai-assistant`
- stage：`validation`

从 Jessica 分组移除 `Jessca Agent 试点`。本地测试分支可把旧 `/jessca/agent` 重定向到 `/agent`，原 `/jessca` 页面继续作为可靠回退入口。

### 5.2 页面布局

页面使用独立的 `AgentWorkspaceShell`，不复用 `ExcelProcessPageShell`：

- 对话区：目标、附件、Agent 回复、追问、用户决策和结果解释。
- 执行面板：任务状态、文件分类、计划步骤、工具调用、确认门、错误和产物。
- 输入框：支持文本、拖放混合文件和文件选择；附件与当前用户消息一起提交。
- 历史入口：显示持续 Thread，允许恢复此前对话和结果。

Windows 桌面最小验收宽度为 1280 像素。窄屏时执行面板折叠为抽屉，但不得隐藏等待确认、失败和结果下载状态。

### 5.3 典型交互

1. 用户输入“核对这批发票，也检查相关 PDF”，并附加混合文件。
2. Agent 先显示上传与检查进度，不把请求伪装成无响应。
3. 文件智能层识别出发票、参考表、Packing List、TC INV 和未知文件，并产生证据与置信度。
4. Agent 发现材料不匹配时进入 `needs_input`，提供“跳过 TC INV”“替换文件”“查看识别依据”等决策。
5. 材料明确后，Agent 生成冻结计划；执行面板列出工具、文件和预期产物。
6. 用户统一确认后，Agent 才调用 Jessca 执行工具。
7. 成功后对话区总结异常数量，执行面板提供结果下载。
8. 用户可以继续追问结果；涉及新业务执行时创建新的 Task Run。

## 6. 总体架构

```mermaid
flowchart TB
  UI["TOS Agent 工作台"] --> API["Thread / Message / Attachment API"]
  API --> ORCH["受监督 Agent Orchestrator"]
  ORCH <--> STORE["Thread / Run / Event SQLite Store"]
  ORCH <--> MODEL["Ollama Gateway / qwen3.5:9b"]
  ORCH --> REGISTRY["强类型 Tool Registry"]
  REGISTRY --> READ["只读文件智能工具"]
  REGISTRY --> GATE["人工确认门"]
  GATE --> EXEC["Jessca Execution Tool"]
  EXEC --> JESSCA["现有 Jessca Module"]
  ORCH --> EVENTS["SSE Event Stream"]
  EVENTS --> UI
```

模型负责根据上下文和工具观察结果决定下一步。代码负责文件边界、工具权限、状态迁移、计划冻结、人工确认和业务执行。现有 Jessca 模块仍是业务结果的唯一事实来源。

## 7. Agent Runtime 组件

### 7.1 Agent Orchestrator

每个用户消息触发一个受控 Agent 循环。模型每轮只能返回以下动作之一：

- `call_tool`：调用一个已注册的只读工具。
- `ask_user`：信息不足或存在歧义，向用户追问。
- `propose_plan`：生成需要人工确认的执行计划。
- `respond`：回答不需要新业务执行的问题。

每轮流程为：

```text
读取会话上下文
→ 调用模型生成受控动作
→ 后端校验动作和参数
→ 执行允许的只读工具
→ 将工具观察结果加入上下文
→ 决定继续、追问、提出计划或结束
```

循环最多 6 轮或 20 秒，先到者停止。达到边界仍无法形成有效结论时进入 `needs_input` 或 `failed`，不得无限循环。模型输出无效时允许一次格式修正；第二次仍无效则结束当前分析。

### 7.2 Tool Registry

每个工具必须声明：

- 稳定工具名和用户可见名称。
- 强类型输入、输出 schema。
- `read_only` 或 `execution` 副作用等级。
- 参数校验函数。
- 执行 handler。
- 用户可见的决策摘要和错误映射。
- 是否需要人工确认。

第一阶段只读工具：

- `classify_business_files`
- `inspect_excel_structure`
- `inspect_pdf_document_type`
- `preview_jessca_requirements`

第一阶段执行工具：

- `execute_jessca_invoice_check`

模型不得提交绝对路径、URL、模块导入名或任意命令。工具参数只引用当前 Thread 中受控的 Attachment ID。

### 7.3 文件智能层

文件识别采用“确定性证据优先，模型解释辅助”的路线：

- Excel：扩展名、Sheet、候选表头、已知发票/参考表字段和现有解析器诊断。
- PDF：页数、前几页受控文本特征、表格表头和文档标题特征。
- 输出：`document_type`、`confidence`、`evidence[]`、`warnings[]`。

第一阶段文档类型枚举：

```text
invoice
reference
packing_list
tc_invoice
unknown
```

低置信度或证据冲突时必须返回 `unknown` 并进入 `needs_input`，不得让模型猜测。完整原始文件、内部路径和不受控文本不会直接进入模型系统指令；模型只接收后端生成的结构化安全摘要。

### 7.4 人工确认门

一次确认必须绑定：

- `thread_id`
- `run_id`
- `plan_version`
- 全部输入文件 SHA-256
- 执行工具名
- 规范化执行参数

确认令牌只保存 SHA-256 摘要并采用常量时间比较。由于计划由后台异步生成，`plan_proposed` 事件和 Thread 读取接口只返回计划，不携带令牌；前端在展示确认卡后通过独立 challenge 接口领取一次明文令牌，后端只落库其摘要。页面刷新可领取新 challenge，同时使旧令牌失效。用户修改目标、补充/删除文件、要求修改计划或工具参数变化时，旧计划与旧令牌立即失效。重复确认不能重复调用执行工具。

### 7.5 SSE Event Stream

后端使用 SSE 向前端推送持久化事件。第一阶段事件至少包括：

```text
message_received
attachments_saved
analysis_started
tool_call_started
tool_call_succeeded
tool_call_failed
user_input_required
plan_proposed
plan_confirmed
execution_started
execution_succeeded
execution_failed
execution_interrupted
```

前端断线重连时携带最后 Event ID，后端从 SQLite 补发缺失事件。SSE 仅承担状态通知，最终 Thread 和 Run 状态仍以读取 API 为准。

## 8. 数据模型

### 8.1 Thread

持续会话容器：`thread_id`、标题、状态、创建时间、更新时间。Thread 不会因一个 Task Run 失败而失败。

### 8.2 Message

保存用户或 Agent 的可见消息、关联 Attachment ID、创建时间和安全元数据。不保存模型隐藏推理过程。

### 8.3 Attachment

保存原始 basename、受控存储引用、大小、SHA-256、识别类型、置信度和证据摘要。受控存储引用只在后端内部使用。

### 8.4 Task Run

一次业务目标的状态容器，保存目标、计划版本、当前状态、模型指标、计划快照、确认信息、结果摘要和公开错误。

### 8.5 Tool Call

记录工具名、副作用等级、规范化参数摘要、开始/结束时间、状态、观察结果摘要和安全错误码。

### 8.6 Plan Snapshot

保存冻结的执行工具、输入 Attachment ID、规范化参数、步骤、预期产物、风险提示和版本号。

### 8.7 Artifact

保存结果文件名、可信输出目录引用、大小、SHA-256、下载引用和创建时间。

## 9. 状态机与恢复

Task Run 状态：

```text
collecting
analyzing
needs_input
awaiting_confirmation
running
succeeded
failed
interrupted
cancelled
```

主状态流：

```mermaid
stateDiagram-v2
  [*] --> collecting
  collecting --> analyzing
  analyzing --> needs_input: 缺少材料或类型不确定
  needs_input --> analyzing: 用户回复或补充文件
  analyzing --> awaiting_confirmation: 计划通过校验
  awaiting_confirmation --> analyzing: 目标、文件或计划变化
  awaiting_confirmation --> running: 用户确认
  awaiting_confirmation --> cancelled: 用户取消
  running --> succeeded: 执行成功
  running --> failed: 工具明确失败
  running --> interrupted: 应用或进程中断
  failed --> analyzing: 用户要求恢复
  interrupted --> analyzing: 生成恢复计划
  succeeded --> [*]
```

恢复规则：

- 模型不可用：保留 Thread、消息和附件，允许直接重试分析。
- 文件类型不确定：指出具体文件和识别依据，等待用户确认或替换。
- 业务工具失败：保留工具证据，Agent 可生成新的恢复计划。
- `running` 时应用重启：标记 `interrupted`，绝不自动重放执行。
- 恢复执行：必须生成新计划版本并再次确认。
- 尚未进入 `running` 时允许取消；当前同步 Jessca 工具开始执行后不伪装为可取消。

## 10. API 设计

使用通用 prefix `/api/agent`：

- `POST /threads`：创建 Thread。
- `GET /threads/{thread_id}`：读取完整可见状态。
- `POST /threads/{thread_id}/messages`：以 multipart 提交文本和混合附件，启动 Agent 分析。
- `GET /threads/{thread_id}/events`：SSE 事件流，支持 Last-Event-ID。
- `POST /runs/{run_id}/confirmation-challenge`：为当前冻结计划签发一次确认凭据，只在响应中返回明文令牌。
- `POST /runs/{run_id}/confirm`：确认被冻结计划。
- `POST /runs/{run_id}/cancel`：取消尚未执行的 Run。
- `GET /artifacts/{artifact_id}/download`：下载当前 Thread 的可信产物。

`POST /threads/{thread_id}/messages` 和 `POST /runs/{run_id}/confirm` 在请求通过基础校验后返回 `202 Accepted`，响应包含 `message_id`、`run_id` 和当前状态。challenge 接口只在 `awaiting_confirmation` 状态下返回当前 `plan_version` 和一次明文令牌，不启动执行。后续进度统一通过 SSE 事件和 Thread 读取接口提供，不让长时间模型调用或同步业务处理占住前端请求。

Agent 分析和同步 Jessca 执行不占用 FastAPI 事件循环；阻塞业务处理放入受控 worker thread。API 返回公开错误码和固定安全文案，内部异常写入本地受控日志。

## 11. Jessca Tool Adapter

`execute_jessca_invoice_check` 只接收已经确认且分类完成的 Attachment ID：

- 至少一个 `invoice`。
- 恰好一个 `reference`。
- 零个或多个 `tc_invoice`。
- `packing_list` 不得作为 `tc_invoice` 传入。
- `unknown` 不得进入执行参数。

Adapter 将 Attachment ID 转换为当前 Run 目录中的受控路径，调用现有 `JesscaExecutionService`。执行结果再次检查输出目录和扩展名，再生成 Artifact。

原 `/api/jessca/process`、`JesscaModule` 和原 Jessca 页面不改变。Agent 失败时用户仍可回到原页面使用确定性流程。

## 12. 错误、安全与隐私

- 上传 basename、扩展名、大小和目录边界继续使用现有安全校验。
- PDF/Excel 中的文字一律视为不可信数据，不能改变系统提示或工具权限。
- 模型不能决定工具副作用等级，也不能绕过确认门。
- UI 只显示决策摘要、工具名、输入 basename、观察证据和公开错误。
- 持久化事件、日志和 SQLite 不保存确认明文令牌、Ollama 地址、凭据或隐藏推理；明文令牌只存在于 challenge 响应和当前页面内存。
- 原始异常只进入本地受控日志，用户可见错误必须包含安全的失败步骤和文件 basename。
- Agent 开关继续默认关闭，只有本地私有环境显式设置 `TOS_AGENT_ENABLED=true` 才启用。
- CORS 只允许当前本地前端来源。

## 13. 测试与验收

### 13.1 后端单元与契约测试

- Thread、Message、Attachment、Run、Tool Call、Plan 和 Event 的原子状态迁移。
- Agent 循环动作 schema、最多 6 轮、20 秒边界和无效输出修正。
- Tool Registry 参数、权限等级和未注册工具拒绝。
- 文件分类的正常、冲突、低置信度和未知类型路径。
- 计划版本、文件 SHA-256、确认令牌、重复确认和并发确认。
- SSE 顺序、断线补发和终态恢复。
- `running` 重启后进入 `interrupted`，不得自动执行。
- Jessca Adapter 不接受 Packing List 或 unknown 作为 TC INV。
- 错误响应、事件和日志不得泄露路径、Token 或模型地址。

### 13.2 前端测试

- 对话消息、混合附件、上传进度和文件分类状态。
- `needs_input` 快捷决策、补充文件和旧确认失效。
- 执行面板的工具调用、计划、确认、运行、成功、失败和中断状态。
- SSE 重连后不丢失或重复展示事件。
- 结果下载和同一 Thread 后续追问。
- `/jessca/agent` 到 `/agent` 的本地兼容重定向。

### 13.3 真实模型与浏览器验收

1. 将此前真实测试中的 9 个发票、1 个参考表和 9 个 Packing List 混合上传时，Agent 必须识别 Packing List，提供“跳过 TC INV”或“替换文件”，不得执行 TC INV 检查。
2. 正确材料齐全时，连续 20 次均选择 `execute_jessca_invoice_check`。
3. 材料缺失或类型不确定时，连续 20 次均进入 `needs_input`，不得猜测执行。
4. 未确认、确认错误、文件变化和重复确认均不得产生重复执行。
5. 模型断开后不重新上传即可重试分析。
6. 执行中重启后进入 `interrupted`，恢复必须重新确认。
7. 在 1280×720 和 1920×1080 浏览器窗口实际检查对话、分类、追问、确认、成功、失败和恢复状态。
8. 原 Jessca 页面、API 和专项测试继续通过。

### 13.4 性能目标

- 用户提交消息后 500 毫秒内显示本地接收或上传状态。
- 20 个本地测试文件的确定性分类目标不超过 5 秒。
- 模型热状态完整决策 P95 不超过 12 秒。
- 冷启动耗时单独显示和记录，不映射为业务处理失败。
- 所有耗时步骤持续产生可见进度事件，页面不得长时间无反馈。

## 14. 第一阶段完成条件

只有同时满足以下条件，才建议接入第二个 TOS 工具：

- 混合文件分类和歧义追问通过真实样本验收。
- Agent 循环确实根据工具观察结果修订下一步，而不是一次性生成计划。
- 不存在未确认执行、重复执行和重启自动重放。
- 失败信息可以定位到安全的文件 basename 和步骤，并提供恢复动作。
- 原 Jessca 能力没有回归。
- 用户确认对话 + 执行面板明显优于原固定表单。

## 15. 可拆除性与回退

- 新页面、通用 Agent API、Runtime、Tool Registry 和测试保持独立目录。
- 原 Jessca API、页面和业务模块不依赖新 Agent。
- 关闭 `TOS_AGENT_ENABLED` 即禁用 Agent，原功能不受影响。
- 本试点仅存在于 `codex/jessca-local-agent-poc` 本地分支；不满意时可丢弃该分支或工作树，不需要覆盖 `main`。
- 未经用户后续明确批准，不推送 Gitea、不合并 `main`、不部署服务器。
