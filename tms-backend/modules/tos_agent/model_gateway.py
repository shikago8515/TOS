"""TOS Agent 模型 Provider 的中立协议与公共数据类型。"""

from __future__ import annotations

import json
from dataclasses import dataclass
from typing import Any, Literal, Protocol, Sequence

import httpx


MODEL_UNAVAILABLE_MESSAGE = "AI 模型服务暂时不可用，请稍后重试。"
MODEL_PROTOCOL_MESSAGE = "AI 模型返回了无法识别的工具参数。"
CHAT_RETRY_DELAYS_SECONDS = (0.25, 0.75)
CHAT_RETRYABLE_STATUS_CODES = frozenset({502, 503, 504})


class ModelUnavailableError(RuntimeError):
    """模型服务无法访问或返回非成功状态。"""


class ModelProtocolError(RuntimeError):
    """模型返回的响应不符合受控调用协议。"""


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


@dataclass(frozen=True)
class ModelHealth:
    reachable: bool
    version: str
    model_name: str
    message: str


@dataclass(frozen=True)
class ModelReply:
    content: str
    tool_calls: tuple[ToolCall, ...]
    total_duration_ms: int
    prompt_tokens: int
    completion_tokens: int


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


def is_retryable_model_error(error: httpx.HTTPError) -> bool:
    if isinstance(error, httpx.ConnectError):
        return True
    return (
        isinstance(error, httpx.HTTPStatusError)
        and error.response.status_code in CHAT_RETRYABLE_STATUS_CODES
    )


def normalize_tool_arguments(raw_arguments: Any) -> dict[str, object]:
    if isinstance(raw_arguments, dict):
        return raw_arguments
    if not isinstance(raw_arguments, str):
        raise ValueError("tool call arguments are not JSON")

    parsed_arguments = json.loads(raw_arguments)
    if not isinstance(parsed_arguments, dict):
        raise ValueError("tool call arguments JSON is not an object")
    return parsed_arguments


def require_non_negative_int(value: Any) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or value < 0:
        raise ValueError("response metric is invalid")
    return value


__all__ = [
    "CHAT_RETRY_DELAYS_SECONDS",
    "MODEL_PROTOCOL_MESSAGE",
    "MODEL_UNAVAILABLE_MESSAGE",
    "ModelGateway",
    "ModelHealth",
    "ModelMessage",
    "ModelProtocolError",
    "ModelReply",
    "ModelUnavailableError",
    "ToolCall",
    "is_retryable_model_error",
    "normalize_tool_arguments",
    "require_non_negative_int",
]
