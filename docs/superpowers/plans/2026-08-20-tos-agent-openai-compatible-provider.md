# TOS Agent OpenAI-compatible Provider Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让服务器 TOS Agent 安全复用现有 OpenAI-compatible `qwen3.5:9b`，同时保持本地 Ollama 兼容和现有 Agent API、工具白名单、人工确认流程不变。

**Architecture:** 新增 Provider-neutral 模型协议和 OpenAI-compatible 网关，通过单一工厂按 `TOS_AGENT_PROVIDER` 创建实现。编排器保存 assistant tool call 与 `tool_call_id`，Provider 各自负责消息序列化、响应规范化、有限重试和脱敏日志。

**Tech Stack:** Python 3、FastAPI、Pydantic、httpx、`unittest`、Docker Compose、PowerShell/Bash 运维脚本。

## Global Constraints

- 工作分支使用 `codex/fix-tos-agent-openai-provider`；执行阶段先通过 `superpowers:using-git-worktrees` 创建隔离工作区。
- 当前主工作区的六份 `2026-08-19` 未跟踪 plan/spec 文档属于已有改动，不读取其内容、不修改、不暂存、不提交。
- `TOS_AGENT_PROVIDER` 默认值必须保持 `ollama`；只有服务器私有配置显式选择 `openai-compatible`。
- 默认模型 ID 保持 `qwen3.5:9b`，默认单次 HTTP 超时保持 `20` 秒，现有重试延迟保持 `0.25s`、`0.75s`。
- 不新增第三方依赖，不重新部署 Ollama、vLLM、Open WebUI 或模型文件。
- 不修改 `/api/agent/*` 请求、响应、SSE、附件或 artifact 下载契约，不修改前端页面。
- 不新增业务工具，不扩大工具权限，不削弱业务执行前人工确认。
- 模型基址、API Key、文件内容和原始模型响应不得进入仓库、提交信息、日志或公开异常。
- 每个实现任务遵循 TDD：先写失败测试，确认失败原因正确，再写最小实现并运行通过。
- 每次提交只包含当前任务列出的文件；执行 `git add` 前先运行 `git status --short --branch`。
- 推送、合并、服务器配置和部署必须再次取得用户明确授权；实施计划本身不视为这些外部操作的授权。

---

## File Structure

- Create: `tms-backend/modules/tos_agent/model_gateway.py` — Provider-neutral DTO、Protocol、公共异常和参数规范化。
- Create: `tms-backend/modules/tos_agent/openai_compatible_gateway.py` — `/models` 与 `/chat/completions` 适配、OpenAI 消息关联和响应规范化。
- Create: `tms-backend/modules/tos_agent/model_gateway_factory.py` — 根据 `TOS_AGENT_PROVIDER` 创建唯一网关实现。
- Modify: `tms-backend/modules/tos_agent/config.py` — Provider、可选 API Key 和 Provider-aware URL 校验。
- Modify: `tms-backend/modules/tos_agent/ollama_gateway.py` — 复用中立类型并保持原有 Ollama payload。
- Modify: `tms-backend/modules/tos_agent/orchestrator.py` — 保存 assistant tool call 和 `tool_call_id`。
- Modify: `tms-backend/modules/tos_agent/service.py` — 通过工厂创建网关。
- Modify: `tms-backend/api/tos_agent_api.py` — 从中立协议导入公开模型异常。
- Modify/Create tests under `tms-backend/tests/` — 配置、协议、两种 Provider、工厂、编排器、Service 和 API 回归。
- Modify: `tms-backend/README.md`, `docs/development-hybrid-backend.md`, `docs/server-deployment-runbook.md` — 配置、数据边界、验证和回退说明。

---

### Task 1: Provider 配置契约

**Files:**
- Modify: `tms-backend/modules/tos_agent/config.py:1-83`
- Test: `tms-backend/tests/test_tos_agent_config.py`

**Interfaces:**
- Consumes: 现有 `load_tos_agent_config(environ: Mapping[str, str] | None) -> TosAgentConfig`。
- Produces: `AgentProvider = Literal["ollama", "openai-compatible"]`；`TosAgentConfig.provider`；`TosAgentConfig.api_key`；`validate_base_url(base_url: str, provider: AgentProvider) -> None`。

- [ ] **Step 1: 写 Provider 与敏感配置失败测试**

在 `test_tos_agent_config.py` 增加以下断言，并把现有默认配置测试补充为 `provider == "ollama"`、`api_key is None`：

```python
def test_openai_compatible_config_allows_api_prefix_and_hides_key(self) -> None:
    secret = "private-model-token"
    config = load_tos_agent_config({
        "TMS_BACKEND_DATA_DIR": str(self.data_dir),
        "TOS_AGENT_ENABLED": "true",
        "TOS_AGENT_PROVIDER": "openai-compatible",
        "TOS_AGENT_BASE_URL": "https://model.example/v1/",
        "TOS_AGENT_API_KEY": secret,
    })

    self.assertEqual("openai-compatible", config.provider)
    self.assertEqual("https://model.example/v1", config.base_url)
    self.assertEqual(secret, config.api_key)
    self.assertNotIn(secret, repr(config))

def test_config_rejects_unknown_provider_without_echoing_value(self) -> None:
    with self.assertRaisesRegex(AgentConfigurationError, "AI 模型配置无效。") as raised:
        load_tos_agent_config({"TOS_AGENT_PROVIDER": "private-provider"})
    self.assertNotIn("private-provider", str(raised.exception))

def test_provider_specific_url_validation_rejects_unsafe_values(self) -> None:
    cases = (
        {"TOS_AGENT_PROVIDER": "ollama", "TOS_AGENT_BASE_URL": "http://host/v1"},
        {"TOS_AGENT_PROVIDER": "openai-compatible", "TOS_AGENT_BASE_URL": "https://user:pass@host/v1"},
        {"TOS_AGENT_PROVIDER": "openai-compatible", "TOS_AGENT_BASE_URL": "https://host/v1/../admin"},
        {"TOS_AGENT_PROVIDER": "openai-compatible", "TOS_AGENT_BASE_URL": "https://host/v1?debug=true"},
    )
    for environ in cases:
        with self.subTest(environ=environ):
            with self.assertRaisesRegex(AgentConfigurationError, "AI 模型服务地址无效。"):
                load_tos_agent_config(environ)
```

- [ ] **Step 2: 运行配置测试并确认按预期失败**

Run:

```powershell
cd tms-backend
python -W error -m unittest tests.test_tos_agent_config -v
```

Expected: FAIL，原因是 `TosAgentConfig` 尚无 `provider`/`api_key`，且 `/v1` 仍被拒绝。

- [ ] **Step 3: 实现最小配置扩展**

在 `config.py` 中使用以下结构；API Key 必须设置 `repr=False`：

```python
from dataclasses import dataclass, field
from pathlib import Path, PurePosixPath
from typing import Literal, Mapping, cast
from urllib.parse import unquote, urlsplit

AgentProvider = Literal["ollama", "openai-compatible"]
_AGENT_PROVIDERS = frozenset({"ollama", "openai-compatible"})

@dataclass(frozen=True)
class TosAgentConfig:
    enabled: bool
    base_url: str
    model_name: str
    timeout_seconds: float
    keep_alive: str
    data_dir: Path
    provider: AgentProvider = "ollama"
    api_key: str | None = field(default=None, repr=False)
```

`load_tos_agent_config()` 必须规范化 Provider 和空 Key：

```python
raw_provider = values.get("TOS_AGENT_PROVIDER", "ollama").strip().lower()
if raw_provider not in _AGENT_PROVIDERS:
    raise AgentConfigurationError("AI 模型配置无效。")
provider = cast(AgentProvider, raw_provider)
api_key = values.get("TOS_AGENT_API_KEY", "").strip() or None
```

`validate_base_url()` 必须：解析端口；拒绝非 HTTP(S)、缺失 host、username/password、query/fragment；Ollama 只允许根路径；OpenAI-compatible 允许安全前缀路径并拒绝解码后的 `..` segment。

- [ ] **Step 4: 运行配置测试并确认通过**

Run:

```powershell
Set-Location tms-backend
python -W error -m unittest tests.test_tos_agent_config -v
```

Expected: PASS，且现有默认值和错误脱敏测试继续通过。

- [ ] **Step 5: 提交配置契约**

```powershell
git status --short --branch
git add -- tms-backend/modules/tos_agent/config.py tms-backend/tests/test_tos_agent_config.py
git commit -m "feat: 添加TOS Agent模型提供方配置"
```

---

### Task 2: 抽离 Provider-neutral 模型协议并回归 Ollama

**Files:**
- Create: `tms-backend/modules/tos_agent/model_gateway.py`
- Modify: `tms-backend/modules/tos_agent/ollama_gateway.py:1-196`
- Modify: `tms-backend/modules/tos_agent/orchestrator.py:26-30,483-488`
- Modify: `tms-backend/api/tos_agent_api.py:25-29`
- Modify: `tms-backend/tests/test_tos_agent_ollama.py`
- Modify: `tms-backend/tests/test_tos_agent_orchestrator.py:13-18`
- Modify: `tms-backend/tests/test_tos_agent_api.py:24-26`

**Interfaces:**
- Consumes: `TosAgentConfig` from Task 1。
- Produces: `ModelGateway` Protocol；`ModelMessage`；`ToolCall`；`ModelHealth`；`ModelReply`；公共模型异常和固定公开文案。

- [ ] **Step 1: 写中立消息和 Ollama 回归失败测试**

把公共类型测试改为从 `modules.tos_agent.model_gateway` 导入，并增加：

```python
def test_chat_preserves_ollama_payload_when_correlation_messages_are_present(self) -> None:
    messages = (
        ModelMessage(role="user", content="检查文件"),
        ModelMessage(
            role="assistant",
            content="",
            tool_calls=(ToolCall(
                name="call_tool",
                arguments={"tool_name": "inspect_inputs"},
                call_id="call-1",
            ),),
        ),
        ModelMessage(
            role="tool",
            content="已完成",
            tool_name="inspect_inputs",
            tool_call_id="call-1",
        ),
    )

    self.gateway.chat(messages, [])

    payload = json.loads(self.requests[0].content)
    self.assertEqual([
        {"role": "user", "content": "检查文件"},
        {"role": "tool", "content": "已完成", "name": "inspect_inputs"},
    ], payload["messages"])
```

- [ ] **Step 2: 运行 Ollama、编排器和 API 测试并确认导入失败**

Run:

```powershell
cd tms-backend
python -W error -m unittest tests.test_tos_agent_ollama tests.test_tos_agent_orchestrator tests.test_tos_agent_api -v
```

Expected: FAIL with `ModuleNotFoundError: modules.tos_agent.model_gateway`。

- [ ] **Step 3: 创建中立协议模块**

`model_gateway.py` 定义：

```python
class ModelUnavailableError(RuntimeError):
    """模型服务无法访问或返回非成功状态。"""

class ModelProtocolError(RuntimeError):
    """模型响应不符合受控调用协议。"""

@dataclass(frozen=True)
class ToolCall:
    name: str
    arguments: dict[str, object]
    call_id: str | None = None

@dataclass(frozen=True)
class ModelMessage:
    role: Literal["system", "user", "assistant", "tool"]
    content: str
    tool_name: str | None = None
    tool_call_id: str | None = None
    tool_calls: tuple[ToolCall, ...] = ()

class ModelGateway(Protocol):
    def health(self) -> ModelHealth:
        raise NotImplementedError

    def chat(
        self,
        messages: Sequence[ModelMessage],
        tools: Sequence[dict[str, object]],
    ) -> ModelReply:
        raise NotImplementedError

    def close(self) -> None:
        raise NotImplementedError
```

把 `MODEL_UNAVAILABLE_MESSAGE`、`MODEL_PROTOCOL_MESSAGE`、`ModelHealth`、`ModelReply`、`normalize_tool_arguments()`、`require_non_negative_int()` 和共享重试判定移入该文件。`is_retryable_model_error()` 只对 `ConnectError` 及 HTTP `502/503/504` 返回 `True`。

- [ ] **Step 4: 迁移 Ollama 实现和中立导入**

`OllamaGateway` 从中立模块导入公共类型。新增私有 `_serialize_ollama_messages()`：跳过带 `tool_calls` 的 assistant correlation 消息；tool 消息继续只输出 `name`，忽略 `tool_call_id`。其余 payload、重试、日志 code、nanoseconds 转毫秒和现有响应行为保持不变。

同步修改 `orchestrator.py`、`tos_agent_api.py` 及测试导入，删除 `_ModelGateway` 私有 Protocol，构造参数改为 `model: ModelGateway`。

- [ ] **Step 5: 运行专项回归并确认通过**

Run:

```powershell
cd tms-backend
python -W error -m unittest tests.test_tos_agent_ollama tests.test_tos_agent_orchestrator tests.test_tos_agent_api -v
```

Expected: PASS；现有 Ollama payload、重试次数、错误文案和脱敏断言不变。

- [ ] **Step 6: 提交中立协议重构**

```powershell
git status --short --branch
git add -- tms-backend/modules/tos_agent/model_gateway.py tms-backend/modules/tos_agent/ollama_gateway.py tms-backend/modules/tos_agent/orchestrator.py tms-backend/api/tos_agent_api.py tms-backend/tests/test_tos_agent_ollama.py tms-backend/tests/test_tos_agent_orchestrator.py tms-backend/tests/test_tos_agent_api.py
git commit -m "refactor: 抽离TOS Agent模型协议"
```

---

### Task 3: OpenAI-compatible Provider

**Files:**
- Create: `tms-backend/modules/tos_agent/openai_compatible_gateway.py`
- Create: `tms-backend/tests/test_tos_agent_openai_compatible.py`

**Interfaces:**
- Consumes: `TosAgentConfig`；Task 2 的 `ModelGateway` DTO、异常、重试判定和参数规范化。
- Produces: `OpenAICompatibleGateway(config, client=None, sleeper=time.sleep, clock=time.monotonic)`。

- [ ] **Step 1: 写健康检查和 payload 失败测试**

用 `httpx.MockTransport` 建立捕获请求的 handler，覆盖：

```python
def test_health_requires_configured_model_in_models_response(self) -> None:
    health = self.gateway.health()
    self.assertTrue(health.reachable)
    self.assertEqual("qwen3.5:9b", health.model_name)
    self.assertEqual("/v1/models", self.requests[0].url.path)

def test_chat_sends_openai_payload_without_ollama_fields(self) -> None:
    reply = self.gateway.chat(
        [ModelMessage(role="user", content="检查文件")],
        [{"type": "function", "function": {"name": "respond", "parameters": {"type": "object"}}}],
    )
    payload = json.loads(self.requests[-1].content)
    self.assertEqual("qwen3.5:9b", payload["model"])
    self.assertEqual("auto", payload["tool_choice"])
    self.assertEqual(0, payload["temperature"])
    self.assertNotIn("think", payload)
    self.assertNotIn("keep_alive", payload)
    self.assertNotIn("options", payload)
    self.assertEqual("call_tool", reply.tool_calls[0].name)
    self.assertEqual("call-1", reply.tool_calls[0].call_id)
```

Mock response 使用标准结构：`choices[0].message.tool_calls`、`usage.prompt_tokens` 和 `usage.completion_tokens`。

- [ ] **Step 2: 写工具关联、认证和错误边界失败测试**

至少增加这些独立测试：

- `test_chat_serializes_assistant_tool_call_and_correlated_tool_result`
- `test_uncorrelated_tool_observation_becomes_labeled_user_context`
- `test_api_key_is_optional_and_never_logged`
- `test_null_content_becomes_empty_string`
- `test_string_and_object_arguments_are_normalized`
- `test_malformed_arguments_raise_protocol_error`
- `test_connect_and_503_errors_use_existing_retry_schedule`
- `test_400_401_403_429_and_read_timeout_are_not_retried`
- `test_close_does_not_close_injected_client`

关联消息的核心断言：

```python
self.assertEqual({
    "role": "assistant",
    "content": None,
    "tool_calls": [{
        "id": "call-1",
        "type": "function",
        "function": {
            "name": "call_tool",
            "arguments": '{"tool_name":"inspect_inputs"}',
        },
    }],
}, payload["messages"][-2])
self.assertEqual({
    "role": "tool",
    "tool_call_id": "call-1",
    "content": "已完成",
}, payload["messages"][-1])
```

- [ ] **Step 3: 运行新测试并确认模块缺失失败**

Run:

```powershell
Set-Location tms-backend
python -W error -m unittest tests.test_tos_agent_openai_compatible -v
```

Expected: FAIL with `ModuleNotFoundError`。

- [ ] **Step 4: 实现 OpenAI-compatible 网关**

构造函数必须完整保存配置、可注入客户端、sleep 和单调时钟，并标记客户端所有权：

```python
class OpenAICompatibleGateway:
    def __init__(
        self,
        config: TosAgentConfig,
        client: httpx.Client | None = None,
        sleeper: Callable[[float], None] = time.sleep,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._config = config
        self._client = client or httpx.Client(timeout=config.timeout_seconds)
        self._owns_client = client is None
        self._sleep = sleeper
        self._clock = clock
```

在同一类中实现 `health(self) -> ModelHealth`、`chat(self, messages: Sequence[ModelMessage], tools: Sequence[dict[str, object]]) -> ModelReply` 和 `close(self) -> None`，具体请求与返回契约使用下一段的逐项要求。

实现要求：

- `_endpoint("/models")` 在 `/v1` 基址下生成 `/v1/models`。
- `_headers()` 仅在 `config.api_key` 非空时加入 Bearer header。
- `chat()` 使用 `stream=False`、`tool_choice="auto"`、`temperature=0`、有界 `max_tokens=384`。
- OpenAI tool call 必须包含非空字符串 ID；缺失时抛 `ModelProtocolError`。
- 无 call ID 的历史 tool 消息序列化为 `role=user`，内容表达式固定为 `f"工具观察（{message.tool_name or 'unknown'}）：\n{message.content}"`。
- 客户端计时差小于零时归零；token 必须为非负整数。
- 日志 code 使用 `openai_compatible_health_request_failed`、`openai_compatible_chat_retry`、`openai_compatible_chat_request_failed`、`openai_compatible_chat_protocol_invalid`，不拼接 URL 或响应正文。

- [ ] **Step 5: 运行 Provider 测试并确认通过**

Run:

```powershell
cd tms-backend
python -W error -m unittest tests.test_tos_agent_openai_compatible -v
python -m compileall modules/tos_agent/openai_compatible_gateway.py modules/tos_agent/model_gateway.py
```

Expected: PASS；compileall 成功。

- [ ] **Step 6: 提交 Provider**

```powershell
git status --short --branch
git add -- tms-backend/modules/tos_agent/openai_compatible_gateway.py tms-backend/tests/test_tos_agent_openai_compatible.py
git commit -m "feat: 支持OpenAI兼容模型接口"
```

---

### Task 4: Provider 工厂与 Service 接入

**Files:**
- Create: `tms-backend/modules/tos_agent/model_gateway_factory.py`
- Create: `tms-backend/tests/test_tos_agent_model_gateway_factory.py`
- Modify: `tms-backend/modules/tos_agent/service.py:33-38,1434-1465`
- Modify: `tms-backend/tests/test_tos_agent_service.py:253-274`

**Interfaces:**
- Consumes: 两个 Provider 类和 `TosAgentConfig.provider`。
- Produces: `build_model_gateway(config: TosAgentConfig) -> ModelGateway`；`build_tos_agent_service()` 不再直接构造 Ollama。

- [ ] **Step 1: 写工厂选择失败测试**

```python
def make_config(provider: AgentProvider) -> TosAgentConfig:
    return TosAgentConfig(
        enabled=True,
        base_url="https://model.example/v1" if provider == "openai-compatible" else "http://model.example:11434",
        model_name="qwen3.5:9b",
        timeout_seconds=20.0,
        keep_alive="10m",
        data_dir=Path("agent-test-data"),
        provider=provider,
    )

class TosAgentModelGatewayFactoryTest(unittest.TestCase):
    def test_builds_ollama_provider(self) -> None:
        config = make_config(provider="ollama")
        with patch("modules.tos_agent.model_gateway_factory.OllamaGateway") as gateway_type:
            gateway = build_model_gateway(config)
        gateway_type.assert_called_once_with(config)
        self.assertIs(gateway_type.return_value, gateway)

    def test_builds_openai_compatible_provider(self) -> None:
        config = make_config(provider="openai-compatible")
        with patch("modules.tos_agent.model_gateway_factory.OpenAICompatibleGateway") as gateway_type:
            gateway = build_model_gateway(config)
        gateway_type.assert_called_once_with(config)
        self.assertIs(gateway_type.return_value, gateway)
```

将 Service disabled 测试从 patch `OllamaGateway` 改为 patch `build_model_gateway`，继续断言关闭状态下工厂不被调用。

- [ ] **Step 2: 运行工厂与 Service 测试并确认失败**

Run:

```powershell
cd tms-backend
python -W error -m unittest tests.test_tos_agent_model_gateway_factory tests.test_tos_agent_service -v
```

Expected: FAIL，因为工厂模块尚不存在且 Service 仍硬编码 Ollama。

- [ ] **Step 3: 实现工厂并接入 Service**

`model_gateway_factory.py`：

```python
def build_model_gateway(config: TosAgentConfig) -> ModelGateway:
    if config.provider == "ollama":
        return OllamaGateway(config)
    if config.provider == "openai-compatible":
        return OpenAICompatibleGateway(config)
    raise AgentConfigurationError("AI 模型配置无效。")
```

`service.py` 使用：

```python
gateway: ModelGateway | None = None
try:
    store = TosAgentStore(resolved_config.data_dir / "agent.sqlite3")
    gateway = build_model_gateway(resolved_config)
    # 保留现有 execution service、registry、orchestrator 和 close_callback 组装。
```

不得在 disabled 分支调用工厂或创建运行资源。

- [ ] **Step 4: 运行工厂、Service 与 API 回归**

Run:

```powershell
cd tms-backend
python -W error -m unittest tests.test_tos_agent_model_gateway_factory tests.test_tos_agent_service tests.test_tos_agent_api -v
```

Expected: PASS；API 仍将 `ModelUnavailableError` 映射为固定 `503`。

- [ ] **Step 5: 提交 Service 接入**

```powershell
git status --short --branch
git add -- tms-backend/modules/tos_agent/model_gateway_factory.py tms-backend/modules/tos_agent/service.py tms-backend/tests/test_tos_agent_model_gateway_factory.py tms-backend/tests/test_tos_agent_service.py
git commit -m "feat: 按配置创建TOS Agent模型网关"
```

---

### Task 5: 编排器保存多轮工具关联

**Files:**
- Modify: `tms-backend/modules/tos_agent/orchestrator.py:769-926`
- Modify: `tms-backend/tests/test_tos_agent_orchestrator.py:128-147,573-604`

**Interfaces:**
- Consumes: Task 2 的 `ToolCall.call_id`、`ModelMessage.tool_calls` 和 `ModelMessage.tool_call_id`。
- Produces: 成功只读工具调用后的 provider-neutral assistant/tool 关联消息。

- [ ] **Step 1: 扩展测试 reply helper 并写失败断言**

让 `_reply()` 接受 `call_id: str | None = None`，并使用 `ToolCall(name=action, arguments=dict(arguments or {}), call_id=call_id)` 构造响应。修改现有 `test_read_only_observation_is_serialized_into_next_turn_then_requests_input`：第一条 reply 传 `call_id="call-1"`，并断言第二轮最后两条消息。

```python
assistant_message, observation_message = model.calls[1][0][-2:]
self.assertEqual("assistant", assistant_message.role)
self.assertEqual("call-1", assistant_message.tool_calls[0].call_id)
self.assertEqual("call_tool", assistant_message.tool_calls[0].name)
self.assertEqual("tool", observation_message.role)
self.assertEqual("call-1", observation_message.tool_call_id)
self.assertEqual("classify_business_files", observation_message.tool_name)
self.assertEqual(self.last_observation.to_model_message(), observation_message.content)
```

另加回归：工具参数校验失败时不得追加 assistant correlation；只有修复 user message 被追加。

- [ ] **Step 2: 运行编排器测试并确认消息数量断言失败**

Run:

```powershell
Set-Location tms-backend
python -W error -m unittest tests.test_tos_agent_orchestrator -v
```

Expected: FAIL，因为当前第二轮只有 observation tool message。

- [ ] **Step 3: 在成功工具执行分支追加关联消息**

在 observation 已通过注册表校验并记录成功 trace 后、追加 tool result 前执行：

```python
model_tool_call = reply.tool_calls[0]
messages.append(ModelMessage(
    role="assistant",
    content=reply.content,
    tool_calls=(model_tool_call,),
))
messages.append(ModelMessage(
    role="tool",
    content=observation.to_model_message(),
    tool_name=action.tool_name,
    tool_call_id=model_tool_call.call_id,
))
```

不要在协议错误、工具参数错误、工具拒绝或执行失败分支追加未完成 correlation。

- [ ] **Step 4: 运行编排器及两个 Provider 回归**

Run:

```powershell
cd tms-backend
python -W error -m unittest tests.test_tos_agent_orchestrator tests.test_tos_agent_ollama tests.test_tos_agent_openai_compatible -v
```

Expected: PASS；Ollama payload 保持原行为，OpenAI payload 包含标准关联序列。

- [ ] **Step 5: 提交关联修复**

```powershell
git status --short --branch
git add -- tms-backend/modules/tos_agent/orchestrator.py tms-backend/tests/test_tos_agent_orchestrator.py
git commit -m "fix: 关联Agent多轮工具调用"
```

---

### Task 6: 文档与完整本地验证

**Files:**
- Modify: `tms-backend/README.md`（TOS Agent 运行与本地专项验证）
- Modify: `docs/development-hybrid-backend.md:65-67`
- Modify: `docs/server-deployment-runbook.md`（私有环境变量、验证、回退）

**Interfaces:**
- Consumes: Tasks 1-5 的最终配置和行为。
- Produces: 与源码一致的操作说明和完整验证证据。

- [ ] **Step 1: 更新后端 Agent 配置表**

在 `tms-backend/README.md` 写明：

配置表必须列出 `TOS_AGENT_PROVIDER`、`TOS_AGENT_BASE_URL`、`TOS_AGENT_MODEL` 和 `TOS_AGENT_API_KEY` 四个变量名，但不得给出服务器真实基址或 Key 的赋值示例。正文明确默认 Provider 仍为 Ollama；服务器显式使用 OpenAI-compatible；模型 ID 为 `qwen3.5:9b`；API Key、模型地址和文件内容禁止写入日志或仓库。命令矩阵加入 `tests.test_tos_agent_openai_compatible` 和 `tests.test_tos_agent_model_gateway_factory`。

- [ ] **Step 2: 更新 hybrid 与部署说明**

`docs/development-hybrid-backend.md` 明确本地客户端继续连接服务器 Agent，不安装模型；用户输入、附件分析结果、工具观察和对话上下文会发送到服务器配置的模型服务，Agent 会话和附件继续保存在 TOS 服务器。文档同时要求上线前确认模型服务的数据去向符合公司内部要求。`docs/server-deployment-runbook.md` 增加服务器私有 `.env` 和 Compose 注入键、`.env` 权限 `600`、只重启后端、非敏感 smoke test 及 `TOS_AGENT_ENABLED=false` 回退。

- [ ] **Step 3: 运行完整 Agent 专项测试**

Run:

```powershell
cd tms-backend
python -W error -m unittest tests.test_tos_agent_store tests.test_tos_agent_config tests.test_tos_agent_ollama tests.test_tos_agent_openai_compatible tests.test_tos_agent_model_gateway_factory tests.test_tos_agent_file_intelligence tests.test_tos_agent_tool_registry tests.test_tos_agent_jessca_tool tests.test_tos_agent_orchestrator tests.test_tos_agent_service tests.test_tos_agent_api tests.test_tos_agent_evaluator tests.test_jessca_module -v
python -m compileall api/tos_agent_api.py modules/tos_agent scripts/evaluate_tos_agent.py
```

Expected: 所有 unittest PASS；compileall 无错误。

- [ ] **Step 4: 运行项目后端检查**

Run from repository root:

```powershell
npm run check:backend
```

Expected: 后端工程检查退出码 `0`。

- [ ] **Step 5: 审查 diff 与敏感信息**

Run:

```powershell
git status --short --branch
git diff --check
git diff --name-only
git grep -n -E "(TOS_AGENT_API_KEY=.+|Bearer [A-Za-z0-9]|LUENTHAI_MODEL_BASE_URL=.+)" -- tms-backend docs
```

Expected: `git diff --check` 无输出；改动文件只属于本计划；敏感信息搜索不返回真实值。

- [ ] **Step 6: 提交文档**

```powershell
git status --short --branch
git add -- tms-backend/README.md docs/development-hybrid-backend.md docs/server-deployment-runbook.md
git commit -m "docs: 更新TOS Agent模型接入说明"
```

---

### Task 7: 代码审查、集成授权与服务器启用

**Files:**
- Server private only: `/home/obito_li/TOS/.env`
- Server private only: `/home/obito_li/TOS/docker-compose.tos.yml`
- No repository file changes unless review finds a defect.

**Interfaces:**
- Consumes: 已通过 Task 6 检查的分支提交；服务器现有模型控制平面环境变量。
- Produces: 已启用的服务器 TOS Agent、部署与回退证据。

- [ ] **Step 1: 请求代码审查并处理结论**

使用 `superpowers:requesting-code-review` 检查配置兼容、Provider 协议、工具关联、日志脱敏和测试覆盖。若审查发现问题，先使用 `superpowers:receiving-code-review` 验证意见，再以新的单主题提交修复并重新运行 Task 6。

- [ ] **Step 2: 获得推送、合并和部署明确授权**

向用户报告提交列表、完整测试结果、未跟踪文件保护状态和风险；未得到明确授权时停止，不执行 `push`、`merge` 或服务器写入。

- [ ] **Step 3: 推送分支并合并 Gitea main**

授权后，先运行 `git status --short --branch`，确保仅保留受保护的未跟踪文档且无实现文件未提交。按仓库既有 Gitea 流程推送 `codex/fix-tos-agent-openai-provider`、合并至 `main`，确认远端检查通过；不得 force push。

- [ ] **Step 4: 不泄露地址地确认模型端点类别**

只把模型基址放入进程内存，解析端点类别并输出 `loopback`、`private-ip`、`public-ip` 或 `hostname`，不得输出 host：

```bash
MODEL_BASE_VALUE=$(sudo docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' luenthai-agent-backend-control-plane | sed -n 's/^LUENTHAI_MODEL_BASE_URL=//p')
test -n "$MODEL_BASE_VALUE"
MODEL_BASE_VALUE="$MODEL_BASE_VALUE" python3 - <<'PY'
import ipaddress
import os
from urllib.parse import urlsplit

host = urlsplit(os.environ["MODEL_BASE_VALUE"]).hostname or ""
if host in {"127.0.0.1", "localhost", "::1"}:
    endpoint_class = "loopback"
else:
    try:
        endpoint_class = "private-ip" if ipaddress.ip_address(host).is_private else "public-ip"
    except ValueError:
        endpoint_class = "hostname"
print(f"model_endpoint_class={endpoint_class}")
PY
```

Expected: 输出一种端点类别且不包含 host。由服务器负责人确认该类别及实际模型平台符合公司数据要求；未确认时停止启用，不上传任何业务文件。

- [ ] **Step 5: 备份服务器私有配置**

在服务器执行：

```bash
SERVER_TOS_ROOT=/home/obito_li/TOS
BACKUP_STAMP=$(date -u +%Y%m%d%H%M%S)
sudo cp --preserve=mode,ownership,timestamps "$SERVER_TOS_ROOT/.env" "$SERVER_TOS_ROOT/.env.agent-backup.$BACKUP_STAMP"
sudo cp --preserve=mode,ownership,timestamps "$SERVER_TOS_ROOT/docker-compose.tos.yml" "$SERVER_TOS_ROOT/docker-compose.tos.yml.agent-backup.$BACKUP_STAMP"
sudo chmod 600 "$SERVER_TOS_ROOT/.env" "$SERVER_TOS_ROOT/.env.agent-backup.$BACKUP_STAMP"
```

Expected: 两个明确命名的备份文件存在；不要打印 `.env` 内容。

- [ ] **Step 6: 将现有模型基址安全写入 TOS 私有 `.env`**

从健康的模型控制平面读取基址到内存，不输出值；用 Python 按 key 更新 `.env`：

```bash
MODEL_BASE_VALUE=$(sudo docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' luenthai-agent-backend-control-plane | sed -n 's/^LUENTHAI_MODEL_BASE_URL=//p')
test -n "$MODEL_BASE_VALUE"
sudo env MODEL_BASE_VALUE="$MODEL_BASE_VALUE" python3 - <<'PY'
import os
from pathlib import Path

path = Path("/home/obito_li/TOS/.env")
updates = {
    "TOS_AGENT_ENABLED": "true",
    "TOS_AGENT_PROVIDER": "openai-compatible",
    "TOS_AGENT_BASE_URL": os.environ["MODEL_BASE_VALUE"],
    "TOS_AGENT_MODEL": "qwen3.5:9b",
    "TOS_AGENT_TIMEOUT_SECONDS": "20",
}
lines = path.read_text(encoding="utf-8").splitlines()
seen: set[str] = set()
result: list[str] = []
for line in lines:
    key = line.split("=", 1)[0] if "=" in line else ""
    if key in updates:
        if key not in seen:
            result.append(f"{key}={updates[key]}")
            seen.add(key)
        continue
    result.append(line)
for key, value in updates.items():
    if key not in seen:
        result.append(f"{key}={value}")
path.write_text("\n".join(result) + "\n", encoding="utf-8")
PY
sudo chmod 600 /home/obito_li/TOS/.env
```

Expected: 命令不打印模型地址；`.env` 权限为 `600`。

- [ ] **Step 7: 在服务器专用 Compose 注入 Agent 变量**

在 `tos-backend.environment` 中加入以下精确映射，保留服务器其他环境变量：

```yaml
TOS_AGENT_ENABLED: ${TOS_AGENT_ENABLED:-false}
TOS_AGENT_PROVIDER: ${TOS_AGENT_PROVIDER:-ollama}
TOS_AGENT_BASE_URL: ${TOS_AGENT_BASE_URL:-http://127.0.0.1:11434}
TOS_AGENT_MODEL: ${TOS_AGENT_MODEL:-qwen3.5:9b}
TOS_AGENT_TIMEOUT_SECONDS: ${TOS_AGENT_TIMEOUT_SECONDS:-20}
TOS_AGENT_API_KEY: ${TOS_AGENT_API_KEY:-}
```

Run:

```bash
cd /home/obito_li/TOS
sudo docker compose -f docker-compose.tos.yml config --quiet
```

Expected: exit code `0`，且命令输出不包含解析后的私有值。

- [ ] **Step 8: 部署 Gitea main 并只重启后端**

执行仓库规定的 `deploy-tos` 流程。部署完成后确认 Compose 保留服务器私有配置；如部署流程同时重建前端，记录这一事实，但不要为本改动运行 Windows Electron 打包。

- [ ] **Step 9: 验证 Agent 与其他接口**

在服务器本机验证：

```bash
curl -fsS http://127.0.0.1:18000/
curl -fsS http://127.0.0.1:18000/api/agent/threads?limit=1
sudo docker compose -f /home/obito_li/TOS/docker-compose.tos.yml logs --tail=120 tos-backend
```

Expected: 根接口返回当前版本；Agent threads 返回 `200`；日志没有模型 URL、Key、文件内容或原始响应。再通过页面使用非敏感输入完成“你能做什么”纯问答，并用受控测试材料验证一次工具调用仍要求人工确认。

- [ ] **Step 10: 验证回退开关**

不要主动关闭已经通过验证的 Agent；仅确认回退命令已记录并可执行：将私有 `.env` 中 `TOS_AGENT_ENABLED=false`，然后运行 `sudo docker compose -f /home/obito_li/TOS/docker-compose.tos.yml up -d tos-backend`。如 smoke test 失败，立即执行该回退，并验证其他后端接口继续正常。

---

## Final Verification Checklist

- [ ] `TOS_AGENT_PROVIDER` 默认仍为 `ollama`。
- [ ] OpenAI-compatible `/models` 和 `/chat/completions` 单元测试通过。
- [ ] assistant tool call 与 tool result 使用相同 `tool_call_id`。
- [ ] Ollama payload、重试和脱敏日志回归通过。
- [ ] disabled 状态不创建运行资源。
- [ ] Agent API 契约和固定 `503` 映射未改变。
- [ ] 业务工具、权限和人工确认未改变。
- [ ] `npm run check:backend` 通过。
- [ ] diff 和日志不包含模型地址、API Key、文件内容或原始模型响应。
- [ ] 模型端点类别和实际数据去向已由服务器负责人确认，且验证过程中未上传敏感文件。
- [ ] 原有六份未跟踪文档未进入任何提交。
- [ ] 服务器配置有明确备份，回退只需关闭 `TOS_AGENT_ENABLED` 并重启后端。
