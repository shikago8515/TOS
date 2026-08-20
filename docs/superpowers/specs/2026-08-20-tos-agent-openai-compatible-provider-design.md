# TOS Agent OpenAI-compatible Provider 设计规格

**日期：** 2026-08-20  
**状态：** 用户已确认设计，待形成实施计划  
**范围：** TOS 后端 Agent 模型网关、服务器私有配置、专项测试和运维文档

## 1. 背景

TOS Agent 当前通过 `OllamaGateway` 调用 `/api/version` 和 `/api/chat`，并且 `TOS_AGENT_ENABLED` 默认关闭。服务器已有独立模型平台，TOS 后端容器能够访问该平台的 OpenAI-compatible 接口；实测 `/models` 返回成功，`qwen3.5:9b` 可用，`/chat/completions` 能返回 function tool call。

当前故障不是服务器缺少模型，而是 TOS Agent 尚未启用，且只实现了 Ollama 协议，无法直接使用服务器现有的 OpenAI-compatible 模型接口。

## 2. 目标

1. 为 TOS Agent 增加 OpenAI-compatible Provider。
2. 服务器使用现有 `qwen3.5:9b`，不重复部署 Ollama 或模型文件。
3. 保留当前 Ollama Provider 和默认行为，兼容本地专项验证。
4. 保持现有 Agent API、前端页面、工具白名单和人工确认流程不变。
5. 模型地址和凭据只通过服务器私有配置注入，不写入仓库、日志或错误响应。
6. 为 OpenAI-compatible 多轮工具调用建立正确的 `tool_call_id` 关联。

## 3. 不在本次范围内

- 不重新设计 TOS Agent 页面。
- 不新增业务工具，也不扩大现有工具权限。
- 不修改 Excel、数据库、浏览器自动化等其他业务模块。
- 不部署新的 Ollama、vLLM、Open WebUI 或协议转换代理。
- 不调整现有模型平台本身的部署和模型清单。
- 不在本次改动中放宽 Agent 的执行前确认要求。

## 4. 已验证事实

- 服务器模型控制平面容器处于健康状态。
- 模型服务的 OpenAI-compatible `/models` 接口可访问。
- 当前模型清单包含 `qwen3.5:9b`。
- TOS 后端容器访问该模型服务时 `/models` 返回 `200`。
- `qwen3.5:9b` 的 `/chat/completions` 请求返回 `200`，并曾成功返回 `finish_reason=tool_calls` 和 function tool call。
- 服务器没有正在监听的 Ollama `/api/tags` 接口，因此不能继续把现有服务当作 Ollama 使用。
- 本地和 Electron 的 TOS Agent 请求已经固定路由到服务器后端，本地客户端不需要安装模型。

## 5. 总体架构

```text
TOS Agent API
      |
TosAgentService
      |
AgentOrchestrator
      |
ModelGateway Protocol
      |-- OllamaGateway
      `-- OpenAICompatibleGateway
```

新增中立的模型协议层，承载 Provider 共用的消息、工具调用、响应指标和异常类型。`AgentOrchestrator` 不再从 `ollama_gateway.py` 导入公共模型类型，而是只依赖中立协议。

Provider 选择由配置和单一工厂函数完成。业务服务不直接判断接口路径，也不感知 Provider 的请求或响应格式。

## 6. 配置契约

| 环境变量 | 默认值 | 说明 |
| --- | --- | --- |
| `TOS_AGENT_ENABLED` | `false` | Agent 总开关 |
| `TOS_AGENT_PROVIDER` | `ollama` | `ollama` 或 `openai-compatible` |
| `TOS_AGENT_BASE_URL` | `http://127.0.0.1:11434` | Provider 基址；服务器使用私有覆盖值 |
| `TOS_AGENT_MODEL` | `qwen3.5:9b` | 模型 ID |
| `TOS_AGENT_TIMEOUT_SECONDS` | `20` | 单次模型 HTTP 请求超时 |
| `TOS_AGENT_KEEP_ALIVE` | `10m` | 仅 Ollama 使用 |
| `TOS_AGENT_API_KEY` | 空 | OpenAI-compatible 可选 Bearer Token |

配置要求：

- 未设置 `TOS_AGENT_PROVIDER` 时继续使用 `ollama`，避免破坏现有本地行为。
- OpenAI-compatible 基址允许带固定 API 前缀，例如 `/v1`。
- URL 必须使用 `http` 或 `https`，禁止 query、fragment、路径穿越和嵌入式账号密码。
- `TOS_AGENT_API_KEY` 在配置对象中不得出现在 `repr`，日志和异常不得输出它。
- 配置错误继续抛出脱敏的 `AgentConfigurationError`。

## 7. 中立模型协议

公共模型类型从 Ollama 实现中拆出，至少包含：

- `ModelGateway`：声明 `chat()`、`health()` 和 `close()` 能力。
- `ModelMessage`：角色、正文、可选工具名、可选 `tool_call_id` 和 assistant tool calls。
- `ToolCall`：可选 Provider call ID、函数名和规范化参数。
- `ModelReply`：正文、工具调用、耗时、输入 token 和输出 token。
- `ModelHealth`：连通状态、Provider 信息、模型名和安全提示。
- `ModelUnavailableError`、`ModelProtocolError` 及固定用户提示。

Provider 负责各自的序列化和响应规范化，编排器只处理上述中立类型。

## 8. OpenAI-compatible Provider

### 8.1 健康检查

- 调用 `${base_url}/models`。
- 验证响应为对象，包含模型列表。
- 验证列表中存在配置的 `model_name`。
- 请求失败、响应结构错误或目标模型不存在时返回不可用状态，不泄露端点或原始响应。

### 8.2 对话请求

调用 `${base_url}/chat/completions`，主要字段为：

- `model`
- `messages`
- `tools`
- `tool_choice: "auto"`
- `stream: false`
- `temperature: 0`
- 有界的最大输出 token

不向 OpenAI-compatible Provider 发送 Ollama 专属的 `think`、`keep_alive` 或 `options` 字段。

当配置 `TOS_AGENT_API_KEY` 时才发送 `Authorization: Bearer ...`；未配置时不生成该请求头。

### 8.3 响应规范化

- 从 `choices[0].message.content` 读取正文；`null` 规范化为空字符串。
- 从 `choices[0].message.tool_calls` 读取 call ID、函数名和 arguments。
- arguments 可以是 JSON 字符串或对象，最终必须规范化为 JSON object。
- token 指标读取 `usage.prompt_tokens` 和 `usage.completion_tokens`。
- 请求耗时使用客户端单调时钟测量，不依赖 Provider 私有字段。
- 缺失 choices、非法工具参数或非 JSON object 参数统一转为 `ModelProtocolError`。

## 9. 多轮工具调用关联

OpenAI-compatible 协议要求工具结果与上一条 assistant tool call 通过 `tool_call_id` 对应。当前编排器只追加工具结果，未保存 assistant tool call，因此需要补充中立的关联信息。

成功执行只读工具后的消息序列为：

```text
user / system context
assistant: tool_calls=[{id, name, arguments}]
tool: tool_call_id=id, content=observation
```

具体规则：

- 只有模型动作通过安全检查、工具白名单和参数校验，并且只读工具执行成功后，才把对应 assistant tool call 和工具结果追加到下一轮消息。
- OpenAI-compatible Provider 要求 tool call ID 非空，并发送标准关联序列。
- Ollama Provider 忽略 OpenAI 专属关联字段，保持当前 Ollama 请求行为。
- 历史遗留、没有 call ID 的工具观察不能直接作为 OpenAI `role=tool` 发送；应转换为带明确标签的普通上下文消息。
- 现有“一次格式修复”、工具白名单和参数安全检查保持不变。

## 10. 重试、错误和日志

- 继续只重试连接失败及 HTTP `502/503/504`。
- 使用当前两次退避延迟，最多三次请求。
- HTTP `400/401/403/429` 和读取超时不自动重试，避免重复负载或掩盖配置问题。
- OpenAI-compatible 和 Ollama 使用相同的公开错误：
  - 模型不可用：`ModelUnavailableError`
  - 响应协议错误：`ModelProtocolError`
- API 层继续把配置错误、禁用和模型不可用映射为固定、脱敏的 `503`。
- 日志只记录 Provider 类型、内部错误代码、异常类型、尝试次数和状态码；不记录 URL、API Key、请求正文、模型原始响应或文件内容。

## 11. 数据和权限边界

- 用户输入、附件分析结果、工具观察和对话上下文会发送到配置的模型服务。
- Agent 会话、附件、工具调用记录和结果文件继续保存在 TOS 服务器。
- 上线前必须确认模型服务的数据去向符合公司内部要求；不能仅凭模型名称推断物理部署位置。
- 本次不增加任何工具权限。
- 业务执行继续要求人工确认，不允许模型绕过确认直接执行。
- Agent 与现有平台共享模型资源，可能增加推理负载；初期应限制使用范围并观察响应时间。

## 12. 服务构建与 API 兼容

- `build_tos_agent_service()` 通过 Provider 工厂创建模型网关，不再硬编码 `OllamaGateway`。
- 关闭状态下仍不创建数据库、运行目录或模型客户端。
- Service 关闭时继续释放自有 `httpx.Client`。
- `/api/agent/*` 的请求、响应、SSE、附件和 artifact 下载契约不变。
- 前端不需要代码修改。

## 13. 预计修改文件

生产代码：

- `tms-backend/modules/tos_agent/config.py`
- 新增中立模型协议模块
- `tms-backend/modules/tos_agent/ollama_gateway.py`
- 新增 `tms-backend/modules/tos_agent/openai_compatible_gateway.py`
- `tms-backend/modules/tos_agent/orchestrator.py`
- `tms-backend/modules/tos_agent/service.py`
- `tms-backend/api/tos_agent_api.py`

测试：

- `tms-backend/tests/test_tos_agent_config.py`
- `tms-backend/tests/test_tos_agent_ollama.py`
- 新增 OpenAI-compatible Provider 测试
- `tms-backend/tests/test_tos_agent_orchestrator.py`
- `tms-backend/tests/test_tos_agent_service.py`
- 必要时调整 `tms-backend/tests/test_tos_agent_api.py` 的中立异常导入

文档：

- `tms-backend/README.md`
- `docs/development-hybrid-backend.md`
- `docs/server-deployment-runbook.md`

## 14. 测试策略

### 14.1 配置测试

- 默认 Provider 仍为 Ollama。
- 显式选择 OpenAI-compatible。
- 拒绝未知 Provider。
- Provider 对 URL path 的差异化校验。
- API Key 不出现在配置输出、日志和异常中。

### 14.2 Provider 单元测试

- `/models` 成功、目标模型缺失和非法响应。
- 请求 payload 不包含 Ollama 专属字段。
- 有/无 API Key 请求头。
- 正文、usage 和工具调用规范化。
- `null` content、字符串 arguments、对象 arguments 和非法 arguments。
- 正确生成 assistant tool call 与 tool result 关联序列。
- 有限重试、不重试状态和日志脱敏。
- 自有客户端与注入客户端的关闭语义。

### 14.3 编排器和服务测试

- 工具执行成功后追加关联消息。
- 没有 call ID 的历史观察使用普通上下文。
- Provider 工厂选择正确实现。
- disabled 状态仍不创建资源。
- API 错误仍返回固定 `503`，不泄露内部信息。

### 14.4 回归验证

- 运行全部 TOS Agent 专项测试。
- 运行后端完整或项目现有最接近的检查入口。
- 验证其他后端 API 不受 Agent 配置影响。

## 15. 服务器部署

服务器模型地址和任何凭据均不写入本设计文档或仓库。

部署顺序：

1. 备份服务器 TOS `.env` 和 `docker-compose.tos.yml`。
2. 在私有 `.env` 中设置 Agent 开关、Provider、模型基址、模型名和可选 Key。
3. 在服务器专用 Compose 的 `tos-backend.environment` 中引用对应变量。
4. 保持 `.env` 权限为 `600`。
5. 部署新后端代码，只重建并重启 `tos-backend`。
6. 检查后端根接口、Agent API、模型连通性和后端日志。
7. 使用非敏感输入完成一次纯问答和一次受控工具调用验证。
8. 再验证 Excel、数据库和其他主要接口仍正常。

## 16. 验收标准

1. `GET /api/agent/threads` 不再因未启用或协议不兼容返回 `503`。
2. “你能做什么”能够得到正常模型回答。
3. `qwen3.5:9b` 能完成至少一次标准 function tool call。
4. 工具结果能够通过 `tool_call_id` 进入下一轮模型调用。
5. 业务执行仍必须经过人工确认。
6. Agent 专项测试和后端检查通过。
7. 日志和 API 响应不包含模型地址、密钥、文件内容或内部原始响应。
8. 其他业务模块的接口和页面不受影响。

## 17. 回退方案

最快回退方式是在服务器私有配置中设置：

```env
TOS_AGENT_ENABLED=false
```

然后只重启 `tos-backend`。这样会关闭 Agent，但不会影响其他业务模块。

如果需要代码级回退，则恢复部署前的后端备份及服务器 Compose/`.env` 备份，再重建 `tos-backend`。回退过程中不删除现有 Agent 数据目录，避免丢失会话和附件。
