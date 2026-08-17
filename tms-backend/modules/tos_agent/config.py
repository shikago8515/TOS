from __future__ import annotations

import os
from math import isfinite
from dataclasses import dataclass
from pathlib import Path
from typing import Mapping
from urllib.parse import urlsplit

from utils.settings import BACKEND_ROOT


class AgentConfigurationError(RuntimeError):
    """本地 Agent 模型配置无效。"""


@dataclass(frozen=True)
class TosAgentConfig:
    enabled: bool
    base_url: str
    model_name: str
    timeout_seconds: float
    keep_alive: str
    data_dir: Path

    def __post_init__(self) -> None:
        normalized_base_url = self.base_url.strip().rstrip("/")
        validate_base_url(normalized_base_url)

        normalized_model_name = self.model_name.strip()
        normalized_keep_alive = self.keep_alive.strip()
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


def load_tos_agent_config(environ: Mapping[str, str] | None = None) -> TosAgentConfig:
    values = os.environ if environ is None else environ
    enabled = values.get("TOS_AGENT_ENABLED", "false").strip().lower() == "true"
    base_url = values.get("TOS_AGENT_BASE_URL", "http://127.0.0.1:11434").rstrip("/")
    model_name = values.get("TOS_AGENT_MODEL", "qwen3.5:9b").strip()
    keep_alive = values.get("TOS_AGENT_KEEP_ALIVE", "10m").strip()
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
    )


def validate_base_url(base_url: str) -> None:
    try:
        parsed = urlsplit(base_url)
        parsed.port
    except ValueError as error:
        raise AgentConfigurationError("AI 模型服务地址无效。") from error

    if (
        parsed.scheme not in {"http", "https"}
        or not parsed.hostname
        or parsed.path not in {"", "/"}
        or parsed.query
        or parsed.fragment
    ):
        raise AgentConfigurationError("AI 模型服务地址无效。")
