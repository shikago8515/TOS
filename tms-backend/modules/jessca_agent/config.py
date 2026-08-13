from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from utils.settings import BACKEND_ROOT, get_settings


class AgentDisabledError(RuntimeError):
    """在未启用 Jessca Agent 时阻止模型调用。"""


class AgentConfigurationError(RuntimeError):
    """Jessca Agent 的模型配置无效。"""


@dataclass(frozen=True)
class JesscaAgentConfig:
    enabled: bool
    base_url: str
    model_name: str
    timeout_seconds: float
    keep_alive: str
    data_dir: Path

    def __post_init__(self) -> None:
        object.__setattr__(self, "base_url", self.base_url.strip().rstrip("/"))

    def require_enabled(self) -> None:
        if not self.enabled:
            raise AgentDisabledError("Jessca Agent 试点未启用。")
        if not self.base_url or not self.model_name:
            raise AgentConfigurationError("Jessca Agent 模型配置不完整。")


def load_jessca_agent_config() -> JesscaAgentConfig:
    settings = get_settings()
    agent_settings = require_mapping(settings.get("agent", {}), "Jessca Agent 配置无效。")
    model_settings = require_mapping(agent_settings.get("model", {}), "Jessca Agent 模型配置无效。")

    enabled = agent_settings.get("enabled", False)
    if not isinstance(enabled, bool):
        raise AgentConfigurationError("Jessca Agent 配置无效。")

    base_url = require_string(model_settings.get("base_url", "")).strip().rstrip("/")
    model_name = require_string(model_settings.get("name", "")).strip()
    keep_alive = require_string(model_settings.get("keep_alive", "10m")).strip()
    timeout_seconds = require_timeout(model_settings.get("timeout_seconds", 20))
    data_root = Path(os.environ.get("TMS_BACKEND_DATA_DIR") or BACKEND_ROOT / "data")

    return JesscaAgentConfig(
        enabled=enabled,
        base_url=base_url,
        model_name=model_name,
        timeout_seconds=timeout_seconds,
        keep_alive=keep_alive,
        data_dir=data_root / "jessca-agent",
    )


def require_mapping(value: Any, message: str) -> dict[str, Any]:
    if not isinstance(value, dict):
        raise AgentConfigurationError(message)
    return value


def require_string(value: Any) -> str:
    if not isinstance(value, str):
        raise AgentConfigurationError("Jessca Agent 模型配置无效。")
    return value


def require_timeout(value: Any) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or value <= 0:
        raise AgentConfigurationError("Jessca Agent 模型配置无效。")
    return float(value)
