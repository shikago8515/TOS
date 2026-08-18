import tempfile
import unittest
from pathlib import Path

from modules.tos_agent.config import AgentConfigurationError, load_tos_agent_config


class TosAgentConfigTest(unittest.TestCase):
    def setUp(self) -> None:
        self.temp_dir = tempfile.TemporaryDirectory()
        self.data_dir = Path(self.temp_dir.name)

    def tearDown(self) -> None:
        self.temp_dir.cleanup()

    def test_config_defaults_to_disabled_and_uses_tos_agent_data_directory(self) -> None:
        config = load_tos_agent_config({"TMS_BACKEND_DATA_DIR": str(self.data_dir)})

        self.assertFalse(config.enabled)
        self.assertEqual(config.base_url, "http://127.0.0.1:11434")
        self.assertEqual(config.model_name, "qwen3.5:9b")
        self.assertEqual(config.timeout_seconds, 20.0)
        self.assertEqual(config.keep_alive, "10m")
        self.assertEqual(config.data_dir, self.data_dir / "tos-agent")

    def test_config_normalizes_allowed_https_endpoint_and_explicit_values(self) -> None:
        config = load_tos_agent_config(
            {
                "TOS_AGENT_ENABLED": " true ",
                "TOS_AGENT_BASE_URL": "https://localhost:11434/",
                "TOS_AGENT_MODEL": " qwen-local ",
                "TOS_AGENT_TIMEOUT_SECONDS": "7.5",
                "TOS_AGENT_KEEP_ALIVE": " 3m ",
            }
        )

        self.assertTrue(config.enabled)
        self.assertEqual(config.base_url, "https://localhost:11434")
        self.assertEqual(config.model_name, "qwen-local")
        self.assertEqual(config.timeout_seconds, 7.5)
        self.assertEqual(config.keep_alive, "3m")

    def test_config_rejects_invalid_endpoint_without_echoing_it(self) -> None:
        endpoint = "ftp://user:password@model.test:11434"

        with self.assertRaisesRegex(AgentConfigurationError, "AI 模型服务地址无效。") as raised:
            load_tos_agent_config({"TOS_AGENT_BASE_URL": endpoint})

        self.assertNotIn(endpoint, str(raised.exception))
        self.assertNotIn("model.test", str(raised.exception))

    def test_config_rejects_invalid_port_syntax_without_echoing_endpoint(self) -> None:
        for endpoint in ("http://[", "http://host:bad", "http://host:99999"):
            with self.subTest(endpoint=endpoint):
                with self.assertRaisesRegex(AgentConfigurationError, "AI 模型服务地址无效。") as raised:
                    load_tos_agent_config({"TOS_AGENT_BASE_URL": endpoint})

                self.assertNotIn(endpoint, str(raised.exception))
                self.assertNotIn("host", str(raised.exception))

    def test_config_rejects_non_root_path_query_and_fragment(self) -> None:
        for endpoint in (
            "http://host/api",
            "http://host?target=chat",
            "http://host/#fragment",
        ):
            with self.subTest(endpoint=endpoint):
                with self.assertRaisesRegex(AgentConfigurationError, "AI 模型服务地址无效。") as raised:
                    load_tos_agent_config({"TOS_AGENT_BASE_URL": endpoint})

                self.assertNotIn(endpoint, str(raised.exception))
                self.assertNotIn("host", str(raised.exception))

    def test_config_rejects_blank_model_and_non_positive_timeout(self) -> None:
        with self.assertRaisesRegex(AgentConfigurationError, "AI 模型配置无效。"):
            load_tos_agent_config({"TOS_AGENT_MODEL": "   "})

        with self.assertRaisesRegex(AgentConfigurationError, "AI 模型配置无效。"):
            load_tos_agent_config({"TOS_AGENT_TIMEOUT_SECONDS": "0"})

        with self.assertRaisesRegex(AgentConfigurationError, "AI 模型配置无效。"):
            load_tos_agent_config({"TOS_AGENT_TIMEOUT_SECONDS": "nan"})
