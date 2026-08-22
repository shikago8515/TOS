from __future__ import annotations

import json
from dataclasses import dataclass
from typing import Any
from urllib.parse import urlsplit


@dataclass(frozen=True)
class ProviderCapabilities:
    vendor: str
    max_tokens_field: str | None
    json_object_mode: bool = False
    disable_thinking: bool = False


_CAPABILITIES_BY_HOST = {
    "api.openai.com": ProviderCapabilities("openai", "max_completion_tokens", True),
    "api.deepseek.com": ProviderCapabilities("deepseek", "max_tokens", True, True),
    # OpenRouter exposes supported_parameters per model. Static aliases can
    # change targets, so the safe baseline must not require JSON mode.
    "openrouter.ai": ProviderCapabilities("openrouter", "max_tokens"),
    "generativelanguage.googleapis.com": ProviderCapabilities("gemini", "max_tokens"),
    "dashscope.aliyuncs.com": ProviderCapabilities("qwen", "max_tokens"),
    "ark.cn-beijing.volces.com": ProviderCapabilities("volcengine", "max_tokens"),
    "api.moonshot.cn": ProviderCapabilities("kimi", "max_tokens"),
    "open.bigmodel.cn": ProviderCapabilities("zhipu", "max_tokens"),
    "api.siliconflow.cn": ProviderCapabilities("siliconflow", "max_tokens"),
    "api.groq.com": ProviderCapabilities("groq", "max_completion_tokens"),
}
_CUSTOM_CAPABILITIES = ProviderCapabilities("custom", "max_tokens")


def provider_capabilities(endpoint: str) -> ProviderCapabilities:
    host = (urlsplit(endpoint).hostname or "").rstrip(".").lower()
    return _CAPABILITIES_BY_HOST.get(host, _CUSTOM_CAPABILITIES)


def build_connection_request(model: str) -> dict[str, Any]:
    # A connection check must not assume optional sampling, reasoning, tool or
    # structured-output support. Model + messages + non-streaming is the common
    # Chat Completions contract shared by all built-in providers.
    return {
        "model": model,
        "messages": [{"role": "user", "content": "Reply with OK."}],
        "stream": False,
    }


def build_analysis_request(
    endpoint: str,
    model: str,
    instructions: str,
    evidence: str,
    *,
    max_output_tokens: int = 1_200,
) -> dict[str, Any]:
    capabilities = provider_capabilities(endpoint)
    body: dict[str, Any] = {
        "model": model,
        "messages": [
            {"role": "system", "content": instructions + " Return only a JSON object."},
            {"role": "user", "content": evidence},
        ],
        "stream": False,
    }
    if capabilities.max_tokens_field:
        body[capabilities.max_tokens_field] = max(256, int(max_output_tokens))
    if capabilities.json_object_mode:
        body["response_format"] = {"type": "json_object"}
    if capabilities.disable_thinking:
        body["thinking"] = {"type": "disabled"}
    return body


def validate_chat_completion_envelope(payload: Any) -> dict[str, Any]:
    choices = payload.get("choices") if isinstance(payload, dict) else None
    first_choice = choices[0] if isinstance(choices, list) and choices else None
    message = first_choice.get("message") if isinstance(first_choice, dict) else None
    if not isinstance(message, dict) or not any(
        key in message
        for key in ("content", "tool_calls", "reasoning", "reasoning_content", "reasoning_details")
    ):
        raise ValueError("response does not contain an OpenAI-compatible message")
    return message


def extract_structured_object(payload: Any) -> dict[str, Any] | None:
    if isinstance(payload, dict) and isinstance(payload.get("analysis"), dict):
        return payload["analysis"]
    if isinstance(payload, dict) and any(
        key in payload for key in ("summary", "suggestions", "answer")
    ):
        return payload

    candidates: list[Any] = []
    if isinstance(payload, dict):
        candidates.extend((payload.get("output_text"), payload.get("text")))
        try:
            message = validate_chat_completion_envelope(payload)
        except ValueError:
            message = None
        if message:
            candidates.append(message.get("content"))
            tool_calls = message.get("tool_calls")
            if isinstance(tool_calls, list):
                for call in tool_calls:
                    function = call.get("function") if isinstance(call, dict) else None
                    if isinstance(function, dict):
                        candidates.append(function.get("arguments"))

    for candidate in candidates:
        parsed = _parse_json_candidate(candidate)
        if isinstance(parsed, dict):
            return parsed
    return None


def _parse_json_candidate(candidate: Any) -> Any:
    if isinstance(candidate, dict):
        return candidate
    if isinstance(candidate, list):
        text_parts: list[str] = []
        for item in candidate:
            if isinstance(item, str):
                text_parts.append(item)
            elif isinstance(item, dict):
                value = item.get("text") or item.get("content")
                if isinstance(value, str):
                    text_parts.append(value)
        candidate = "".join(text_parts)
    if not isinstance(candidate, str) or not candidate.strip():
        return None
    text = candidate.strip()
    for source in (text, _strip_code_fence(text)):
        try:
            return json.loads(source)
        except (TypeError, ValueError):
            pass
    return _first_balanced_json_object(text)


def _strip_code_fence(text: str) -> str:
    if not text.startswith("```") or not text.endswith("```"):
        return text
    first_newline = text.find("\n")
    if first_newline < 0:
        return text
    return text[first_newline + 1 : -3].strip()


def _first_balanced_json_object(text: str) -> dict[str, Any] | None:
    for start, character in enumerate(text):
        if character != "{":
            continue
        depth = 0
        in_string = False
        escaped = False
        for index in range(start, len(text)):
            current = text[index]
            if in_string:
                if escaped:
                    escaped = False
                elif current == "\\":
                    escaped = True
                elif current == '"':
                    in_string = False
                continue
            if current == '"':
                in_string = True
            elif current == "{":
                depth += 1
            elif current == "}":
                depth -= 1
                if depth == 0:
                    try:
                        parsed = json.loads(text[start : index + 1])
                    except (TypeError, ValueError):
                        break
                    return parsed if isinstance(parsed, dict) else None
    return None
