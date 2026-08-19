from __future__ import annotations

import json
import logging
import time
from dataclasses import dataclass
from typing import Any, Callable, Literal, Sequence

import httpx

from .config import TosAgentConfig


logger = logging.getLogger(__name__)
MODEL_UNAVAILABLE_MESSAGE = "AI 模型服务暂时不可用，请稍后重试。"
MODEL_PROTOCOL_MESSAGE = "AI 模型返回了无法识别的工具参数。"
_CHAT_RETRY_DELAYS_SECONDS = (0.25, 0.75)
_CHAT_RETRYABLE_STATUS_CODES = frozenset({502, 503, 504})


class ModelUnavailableError(RuntimeError):
    """Ollama 服务无法访问或返回非成功状态。"""


class ModelProtocolError(RuntimeError):
    """Ollama 返回的响应不符合受控调用协议。"""


@dataclass(frozen=True)
class ModelMessage:
    role: Literal["system", "user", "assistant", "tool"]
    content: str
    tool_name: str | None = None

    def to_ollama(self) -> dict[str, str]:
        message = {"role": self.role, "content": self.content}
        if self.role == "tool" and self.tool_name:
            message["name"] = self.tool_name
        return message


@dataclass(frozen=True)
class ToolCall:
    name: str
    arguments: dict[str, object]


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


class OllamaGateway:
    def __init__(
        self,
        config: TosAgentConfig,
        client: httpx.Client | None = None,
        sleeper: Callable[[float], None] = time.sleep,
    ) -> None:
        self._config = config
        self._client = client or httpx.Client(timeout=config.timeout_seconds)
        self._owns_client = client is None
        self._sleep = sleeper

    def close(self) -> None:
        if self._owns_client:
            self._client.close()

    def health(self) -> ModelHealth:
        try:
            response = self._client.get(self._endpoint("/api/version"))
            response.raise_for_status()
            payload = response.json()
            if not isinstance(payload, dict) or not isinstance(payload.get("version"), str):
                raise ValueError("missing string version")
        except (httpx.HTTPError, TypeError, ValueError) as error:
            logger.warning(
                "TOS Agent 模型健康检查失败：code=ollama_health_request_failed error_type=%s",
                type(error).__name__,
            )
            return ModelHealth(
                reachable=False,
                version="",
                model_name=self._config.model_name,
                message=MODEL_UNAVAILABLE_MESSAGE,
            )

        return ModelHealth(
            reachable=True,
            version=payload["version"],
            model_name=self._config.model_name,
            message="AI 模型服务可用。",
        )

    def chat(
        self,
        messages: Sequence[ModelMessage],
        tools: Sequence[dict[str, object]],
    ) -> ModelReply:
        payload = {
            "model": self._config.model_name,
            "stream": False,
            "think": False,
            "keep_alive": self._config.keep_alive,
            "options": {"temperature": 0, "seed": 0, "num_predict": 384},
            "messages": [message.to_ollama() for message in messages],
            "tools": list(tools),
        }
        response = self._request_chat(payload)

        try:
            return normalize_model_reply(response.json())
        except (TypeError, ValueError, KeyError, json.JSONDecodeError) as error:
            logger.warning(
                "TOS Agent 模型协议解析失败：code=ollama_chat_protocol_invalid error_type=%s",
                type(error).__name__,
            )
            raise ModelProtocolError(MODEL_PROTOCOL_MESSAGE) from error

    def _request_chat(self, payload: dict[str, object]) -> httpx.Response:
        last_error: httpx.HTTPError | None = None

        for attempt_index in range(len(_CHAT_RETRY_DELAYS_SECONDS) + 1):
            try:
                response = self._client.post(self._endpoint("/api/chat"), json=payload)
                response.raise_for_status()
                return response
            except httpx.HTTPError as error:
                last_error = error
                if (
                    attempt_index >= len(_CHAT_RETRY_DELAYS_SECONDS)
                    or not _is_retryable_chat_error(error)
                ):
                    break

                delay_seconds = _CHAT_RETRY_DELAYS_SECONDS[attempt_index]
                status_code = (
                    error.response.status_code
                    if isinstance(error, httpx.HTTPStatusError)
                    else "none"
                )
                logger.warning(
                    "TOS Agent 模型调用准备重试："
                    "code=ollama_chat_retry attempt=%s retry_delay_ms=%s "
                    "error_type=%s status_code=%s",
                    attempt_index + 1,
                    int(delay_seconds * 1_000),
                    type(error).__name__,
                    status_code,
                )
                self._sleep(delay_seconds)

        assert last_error is not None
        logger.warning(
            "TOS Agent 模型调用失败：code=ollama_chat_request_failed error_type=%s",
            type(last_error).__name__,
        )
        raise ModelUnavailableError(MODEL_UNAVAILABLE_MESSAGE) from last_error

    def _endpoint(self, path: str) -> str:
        return f"{self._config.base_url}{path}"


def _is_retryable_chat_error(error: httpx.HTTPError) -> bool:
    if isinstance(error, httpx.ConnectError):
        return True
    return (
        isinstance(error, httpx.HTTPStatusError)
        and error.response.status_code in _CHAT_RETRYABLE_STATUS_CODES
    )


def normalize_model_reply(payload: Any) -> ModelReply:
    if not isinstance(payload, dict):
        raise ValueError("response payload is not an object")

    message = payload.get("message")
    if not isinstance(message, dict):
        raise ValueError("response message is not an object")

    content = message.get("content", "")
    if not isinstance(content, str):
        raise ValueError("response content is not a string")

    raw_tool_calls = message.get("tool_calls", [])
    if not isinstance(raw_tool_calls, list):
        raise ValueError("response tool_calls is not a list")

    return ModelReply(
        content=content,
        tool_calls=tuple(normalize_tool_call(item) for item in raw_tool_calls),
        total_duration_ms=nanoseconds_to_milliseconds(payload.get("total_duration", 0)),
        prompt_tokens=require_non_negative_int(payload.get("prompt_eval_count", 0)),
        completion_tokens=require_non_negative_int(payload.get("eval_count", 0)),
    )


def normalize_tool_call(raw_tool_call: Any) -> ToolCall:
    if not isinstance(raw_tool_call, dict):
        raise ValueError("tool call is not an object")
    function = raw_tool_call.get("function")
    if not isinstance(function, dict):
        raise ValueError("tool call function is not an object")

    name = function.get("name")
    if not isinstance(name, str) or not name:
        raise ValueError("tool call function name is invalid")

    return ToolCall(name=name, arguments=normalize_tool_arguments(function.get("arguments")))


def normalize_tool_arguments(raw_arguments: Any) -> dict[str, object]:
    if isinstance(raw_arguments, dict):
        return raw_arguments
    if not isinstance(raw_arguments, str):
        raise ValueError("tool call arguments are not JSON")

    parsed_arguments = json.loads(raw_arguments)
    if not isinstance(parsed_arguments, dict):
        raise ValueError("tool call arguments JSON is not an object")
    return parsed_arguments


def nanoseconds_to_milliseconds(value: Any) -> int:
    return require_non_negative_int(value) // 1_000_000


def require_non_negative_int(value: Any) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or value < 0:
        raise ValueError("response metric is invalid")
    return value
