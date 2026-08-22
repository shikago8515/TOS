"""OpenAI-compatible 模型服务适配器。"""

from __future__ import annotations

import json
import logging
import time
from typing import Any, Callable, NoReturn, Sequence

import httpx

from .config import TosAgentConfig
from .model_gateway import (
    CHAT_RETRY_DELAYS_SECONDS,
    MODEL_PROTOCOL_MESSAGE,
    MODEL_UNAVAILABLE_MESSAGE,
    ModelHealth,
    ModelMessage,
    ModelProtocolError,
    ModelReply,
    ModelUnavailableError,
    ToolCall,
    is_retryable_model_error,
    normalize_tool_arguments,
    require_non_negative_int,
)


logger = logging.getLogger(__name__)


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

    def close(self) -> None:
        if self._owns_client:
            self._client.close()

    def health(self) -> ModelHealth:
        try:
            response = self._client.get(
                self._endpoint("/models"),
                headers=self._headers(),
            )
            response.raise_for_status()
            payload = response.json()
            if not isinstance(payload, dict):
                raise ValueError("models response is not an object")
            raw_models = payload.get("data")
            if not isinstance(raw_models, list):
                raise ValueError("models data is not a list")
            available_models = {
                item["id"]
                for item in raw_models
                if isinstance(item, dict)
                and isinstance(item.get("id"), str)
                and item["id"]
            }
            if self._config.model_name not in available_models:
                raise ValueError("configured model is unavailable")
        except (httpx.HTTPError, TypeError, ValueError, KeyError) as error:
            logger.warning(
                "TOS Agent 模型健康检查失败："
                "code=openai_compatible_health_request_failed error_type=%s",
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
            version="openai-compatible",
            model_name=self._config.model_name,
            message="AI 模型服务可用。",
        )

    def chat(
        self,
        messages: Sequence[ModelMessage],
        tools: Sequence[dict[str, object]],
    ) -> ModelReply:
        try:
            serialized_messages = serialize_openai_messages(messages)
        except (TypeError, ValueError) as error:
            self._raise_protocol_error(error)

        payload: dict[str, object] = {
            "model": self._config.model_name,
            "messages": serialized_messages,
            "tools": list(tools),
            # Orchestrator 每轮都要求返回一个受控动作，禁止模型退化为无结构的普通文本。
            "tool_choice": "required",
            "stream": False,
            "temperature": 0,
            "max_tokens": 384,
        }
        started_at = self._clock()
        response = self._request_chat(payload)
        elapsed_milliseconds = max(
            0,
            round((self._clock() - started_at) * 1_000),
        )

        try:
            return normalize_openai_reply(
                response.json(),
                total_duration_ms=elapsed_milliseconds,
            )
        except (TypeError, ValueError, KeyError) as error:
            self._raise_protocol_error(error)

    def _request_chat(self, payload: dict[str, object]) -> httpx.Response:
        last_error: httpx.HTTPError | None = None

        for attempt_index in range(len(CHAT_RETRY_DELAYS_SECONDS) + 1):
            try:
                response = self._client.post(
                    self._endpoint("/chat/completions"),
                    headers=self._headers(),
                    json=payload,
                )
                response.raise_for_status()
                return response
            except httpx.HTTPError as error:
                last_error = error
                if (
                    attempt_index >= len(CHAT_RETRY_DELAYS_SECONDS)
                    or not is_retryable_model_error(error)
                ):
                    break

                delay_seconds = CHAT_RETRY_DELAYS_SECONDS[attempt_index]
                status_code = (
                    error.response.status_code
                    if isinstance(error, httpx.HTTPStatusError)
                    else "none"
                )
                logger.warning(
                    "TOS Agent 模型调用准备重试："
                    "code=openai_compatible_chat_retry attempt=%s "
                    "retry_delay_ms=%s error_type=%s status_code=%s",
                    attempt_index + 1,
                    int(delay_seconds * 1_000),
                    type(error).__name__,
                    status_code,
                )
                self._sleep(delay_seconds)

        assert last_error is not None
        logger.warning(
            "TOS Agent 模型调用失败："
            "code=openai_compatible_chat_request_failed error_type=%s",
            type(last_error).__name__,
        )
        raise ModelUnavailableError(MODEL_UNAVAILABLE_MESSAGE) from last_error

    def _endpoint(self, path: str) -> str:
        return f"{self._config.base_url}{path}"

    def _headers(self) -> dict[str, str]:
        if self._config.api_key is None:
            return {}
        return {"Authorization": f"Bearer {self._config.api_key}"}

    @staticmethod
    def _raise_protocol_error(error: Exception) -> NoReturn:
        logger.warning(
            "TOS Agent 模型协议解析失败："
            "code=openai_compatible_chat_protocol_invalid error_type=%s",
            type(error).__name__,
        )
        raise ModelProtocolError(MODEL_PROTOCOL_MESSAGE) from error


def serialize_openai_messages(
    messages: Sequence[ModelMessage],
) -> list[dict[str, object]]:
    serialized_messages: list[dict[str, object]] = []
    for message in messages:
        if message.role == "assistant" and message.tool_calls:
            serialized_messages.append(
                {
                    "role": "assistant",
                    "content": message.content or None,
                    "tool_calls": [
                        serialize_openai_tool_call(tool_call)
                        for tool_call in message.tool_calls
                    ],
                }
            )
            continue

        if message.role == "tool":
            if isinstance(message.tool_call_id, str) and message.tool_call_id.strip():
                serialized_messages.append(
                    {
                        "role": "tool",
                        "tool_call_id": message.tool_call_id,
                        "content": message.content,
                    }
                )
            else:
                tool_name = message.tool_name or "unknown"
                serialized_messages.append(
                    {
                        "role": "user",
                        "content": f"工具观察（{tool_name}）：\n{message.content}",
                    }
                )
            continue

        serialized_messages.append(
            {"role": message.role, "content": message.content}
        )
    return serialized_messages


def serialize_openai_tool_call(tool_call: ToolCall) -> dict[str, object]:
    if not isinstance(tool_call.call_id, str) or not tool_call.call_id.strip():
        raise ValueError("tool call id is invalid")
    if not isinstance(tool_call.name, str) or not tool_call.name.strip():
        raise ValueError("tool call function name is invalid")
    return {
        "id": tool_call.call_id,
        "type": "function",
        "function": {
            "name": tool_call.name,
            "arguments": json.dumps(
                tool_call.arguments,
                ensure_ascii=False,
                separators=(",", ":"),
            ),
        },
    }


def normalize_openai_reply(
    payload: Any,
    *,
    total_duration_ms: int,
) -> ModelReply:
    if not isinstance(payload, dict):
        raise ValueError("response payload is not an object")

    choices = payload.get("choices")
    if not isinstance(choices, list) or not choices:
        raise ValueError("response choices are invalid")
    first_choice = choices[0]
    if not isinstance(first_choice, dict):
        raise ValueError("response choice is not an object")
    message = first_choice.get("message")
    if not isinstance(message, dict):
        raise ValueError("response message is not an object")

    content = message.get("content", "")
    if content is None:
        content = ""
    if not isinstance(content, str):
        raise ValueError("response content is not a string")

    raw_tool_calls = message.get("tool_calls", [])
    if raw_tool_calls is None:
        raw_tool_calls = []
    if not isinstance(raw_tool_calls, list):
        raise ValueError("response tool_calls is not a list")

    usage = payload.get("usage", {})
    if not isinstance(usage, dict):
        raise ValueError("response usage is not an object")

    return ModelReply(
        content=content,
        tool_calls=tuple(
            normalize_openai_tool_call(item) for item in raw_tool_calls
        ),
        total_duration_ms=require_non_negative_int(total_duration_ms),
        prompt_tokens=require_non_negative_int(usage.get("prompt_tokens", 0)),
        completion_tokens=require_non_negative_int(
            usage.get("completion_tokens", 0)
        ),
    )


def normalize_openai_tool_call(raw_tool_call: Any) -> ToolCall:
    if not isinstance(raw_tool_call, dict):
        raise ValueError("tool call is not an object")

    call_id = raw_tool_call.get("id")
    if not isinstance(call_id, str) or not call_id.strip():
        raise ValueError("tool call id is invalid")
    function = raw_tool_call.get("function")
    if not isinstance(function, dict):
        raise ValueError("tool call function is not an object")
    name = function.get("name")
    if not isinstance(name, str) or not name.strip():
        raise ValueError("tool call function name is invalid")

    return ToolCall(
        name=name,
        arguments=normalize_tool_arguments(function.get("arguments")),
        call_id=call_id,
    )


__all__ = ["OpenAICompatibleGateway"]
