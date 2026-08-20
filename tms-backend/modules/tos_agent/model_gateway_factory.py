"""按 TOS Agent 配置创建模型 Provider。"""

from __future__ import annotations

from .config import AgentConfigurationError, TosAgentConfig
from .model_gateway import ModelGateway
from .ollama_gateway import OllamaGateway
from .openai_compatible_gateway import OpenAICompatibleGateway


def build_model_gateway(config: TosAgentConfig) -> ModelGateway:
    if config.provider == "ollama":
        return OllamaGateway(config)
    if config.provider == "openai-compatible":
        return OpenAICompatibleGateway(config)
    raise AgentConfigurationError("AI 模型配置无效。")


__all__ = ["build_model_gateway"]
