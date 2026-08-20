from __future__ import annotations

import os
from math import isfinite
from dataclasses import dataclass, field
from pathlib import Path, PurePosixPath
from typing import Literal, Mapping, cast
from urllib.parse import unquote, urlsplit

from utils.settings import BACKEND_ROOT


class AgentConfigurationError(RuntimeError):
    """本地 Agent 模型配置无效。"""


AgentProvider = Literal["ollama", "openai-compatible"]
_AGENT_PROVIDERS = frozenset({"ollama", "openai-compatible"})
_MAX_URL_PATH_DECODE_ROUNDS = 8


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

    def __post_init__(self) -> None:
        try:
            normalized_provider = self.provider.strip().lower()
        except (AttributeError, TypeError) as error:
            raise AgentConfigurationError("AI 模型配置无效。") from error
        if normalized_provider not in _AGENT_PROVIDERS:
            raise AgentConfigurationError("AI 模型配置无效。")
        provider = cast(AgentProvider, normalized_provider)

        normalized_base_url = self.base_url.strip().rstrip("/")
        validate_base_url(normalized_base_url, provider)

        normalized_model_name = self.model_name.strip()
        normalized_keep_alive = self.keep_alive.strip()
        if self.api_key is not None and not isinstance(self.api_key, str):
            raise AgentConfigurationError("AI 模型配置无效。")
        normalized_api_key = self.api_key.strip() if self.api_key else None
        if (
            not normalized_model_name
            or not normalized_keep_alive
            or not isfinite(self.timeout_seconds)
            or self.timeout_seconds <= 0
        ):
            raise AgentConfigurationError("AI 模型配置无效。")

        object.__setattr__(self, "base_url", normalized_base_url)
        object.__setattr__(self, "model_name", normalized_model_name)
        object.__setattr__(self, "keep_alive", normalized_keep_alive)
        object.__setattr__(self, "timeout_seconds", float(self.timeout_seconds))
        object.__setattr__(self, "data_dir", Path(self.data_dir))
        object.__setattr__(self, "provider", provider)
        object.__setattr__(self, "api_key", normalized_api_key)


def load_tos_agent_config(environ: Mapping[str, str] | None = None) -> TosAgentConfig:
    values = os.environ if environ is None else environ
    enabled = values.get("TOS_AGENT_ENABLED", "false").strip().lower() == "true"
    raw_provider = values.get("TOS_AGENT_PROVIDER", "ollama").strip().lower()
    if raw_provider not in _AGENT_PROVIDERS:
        raise AgentConfigurationError("AI 模型配置无效。")
    provider = cast(AgentProvider, raw_provider)
    base_url = values.get("TOS_AGENT_BASE_URL", "http://127.0.0.1:11434").rstrip("/")
    model_name = values.get("TOS_AGENT_MODEL", "qwen3.5:9b").strip()
    keep_alive = values.get("TOS_AGENT_KEEP_ALIVE", "10m").strip()
    api_key = values.get("TOS_AGENT_API_KEY", "").strip() or None
    data_root = Path(values.get("TMS_BACKEND_DATA_DIR") or BACKEND_ROOT / "data")

    try:
        timeout_seconds = float(values.get("TOS_AGENT_TIMEOUT_SECONDS", "20"))
    except (TypeError, ValueError) as error:
        raise AgentConfigurationError("AI 模型配置无效。") from error

    return TosAgentConfig(
        enabled=enabled,
        base_url=base_url,
        model_name=model_name,
        timeout_seconds=timeout_seconds,
        keep_alive=keep_alive,
        data_dir=data_root / "tos-agent",
        provider=provider,
        api_key=api_key,
    )


def validate_base_url(base_url: str, provider: AgentProvider = "ollama") -> None:
    try:
        parsed = urlsplit(base_url)
        parsed.port
    except ValueError as error:
        raise AgentConfigurationError("AI 模型服务地址无效。") from error

    if (
        parsed.scheme not in {"http", "https"}
        or not parsed.hostname
        or parsed.username is not None
        or parsed.password is not None
        or parsed.query
        or parsed.fragment
    ):
        raise AgentConfigurationError("AI 模型服务地址无效。")

    if provider == "ollama":
        if parsed.path not in {"", "/"}:
            raise AgentConfigurationError("AI 模型服务地址无效。")
        return

    decoded_path = parsed.path
    for _ in range(_MAX_URL_PATH_DECODE_ROUNDS + 1):
        if ".." in PurePosixPath(decoded_path).parts or "\\" in decoded_path:
            raise AgentConfigurationError("AI 模型服务地址无效。")
        next_path = unquote(decoded_path)
        if next_path == decoded_path:
            return
        decoded_path = next_path

    # 多层编码超过固定上限时 fail closed，避免借由重复编码绕过路径边界。
    raise AgentConfigurationError("AI 模型服务地址无效。")
