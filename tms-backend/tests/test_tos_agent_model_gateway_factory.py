import unittest
from pathlib import Path
from unittest.mock import patch

from modules.tos_agent.config import AgentProvider, TosAgentConfig
from modules.tos_agent.model_gateway_factory import build_model_gateway


def make_config(provider: AgentProvider) -> TosAgentConfig:
    return TosAgentConfig(
        enabled=True,
        base_url=(
            "https://model.example/v1"
            if provider == "openai-compatible"
            else "http://model.example:11434"
        ),
        model_name="qwen3.5:9b",
        timeout_seconds=20.0,
        keep_alive="10m",
        data_dir=Path("agent-test-data"),
        provider=provider,
    )


class TosAgentModelGatewayFactoryTest(unittest.TestCase):
    def test_builds_ollama_provider(self) -> None:
        config = make_config(provider="ollama")

        with patch(
            "modules.tos_agent.model_gateway_factory.OllamaGateway"
        ) as gateway_type:
            gateway = build_model_gateway(config)

        gateway_type.assert_called_once_with(config)
        self.assertIs(gateway_type.return_value, gateway)

    def test_builds_openai_compatible_provider(self) -> None:
        config = make_config(provider="openai-compatible")

        with patch(
            "modules.tos_agent.model_gateway_factory.OpenAICompatibleGateway"
        ) as gateway_type:
            gateway = build_model_gateway(config)

        gateway_type.assert_called_once_with(config)
        self.assertIs(gateway_type.return_value, gateway)
