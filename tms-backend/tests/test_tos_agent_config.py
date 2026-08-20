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
        self.assertEqual(config.provider, "ollama")
        self.assertEqual(config.base_url, "http://127.0.0.1:11434")
        self.assertEqual(config.model_name, "qwen3.5:9b")
        self.assertEqual(config.timeout_seconds, 20.0)
        self.assertEqual(config.keep_alive, "10m")
        self.assertIsNone(config.api_key)
        self.assertEqual(config.data_dir, self.data_dir / "tos-agent")

    def test_openai_compatible_config_allows_api_prefix_and_hides_key(self) -> None:
        secret = "private-model-token"
        config = load_tos_agent_config(
            {
                "TMS_BACKEND_DATA_DIR": str(self.data_dir),
                "TOS_AGENT_ENABLED": "true",
                "TOS_AGENT_PROVIDER": "openai-compatible",
                "TOS_AGENT_BASE_URL": "https://model.example/v1/",
                "TOS_AGENT_API_KEY": secret,
            }
        )

        self.assertEqual(config.provider, "openai-compatible")
        self.assertEqual(config.base_url, "https://model.example/v1")
        self.assertEqual(config.api_key, secret)
        self.assertNotIn(secret, repr(config))

    def test_config_rejects_unknown_provider_without_echoing_value(self) -> None:
        provider = "private-provider"

        with self.assertRaisesRegex(
            AgentConfigurationError,
            "AI 模型配置无效。",
        ) as raised:
            load_tos_agent_config({"TOS_AGENT_PROVIDER": provider})

        self.assertNotIn(provider, str(raised.exception))

    def test_provider_specific_url_validation_rejects_unsafe_values(self) -> None:
        cases = (
            {
                "TOS_AGENT_PROVIDER": "ollama",
                "TOS_AGENT_BASE_URL": "http://host/v1",
            },
            {
                "TOS_AGENT_PROVIDER": "openai-compatible",
                "TOS_AGENT_BASE_URL": "https://user:pass@host/v1",
            },
            {
                "TOS_AGENT_PROVIDER": "openai-compatible",
                "TOS_AGENT_BASE_URL": "https://host/v1/../admin",
            },
            {
                "TOS_AGENT_PROVIDER": "openai-compatible",
                "TOS_AGENT_BASE_URL": "https://host/v1?debug=true",
            },
        )

        for environ in cases:
            with self.subTest(environ=environ):
                with self.assertRaisesRegex(
                    AgentConfigurationError,
                    "AI 模型服务地址无效。",
                ):
                    load_tos_agent_config(environ)

    def test_openai_compatible_rejects_encoded_traversal_and_excessive_decoding(self) -> None:
        deeply_encoded_safe_segment = "%41"
        for _ in range(9):
            deeply_encoded_safe_segment = deeply_encoded_safe_segment.replace("%", "%25")

        endpoints = (
            "https://host/v1/%2525252e%2525252e/admin",
            f"https://host/v1/{deeply_encoded_safe_segment}",
        )

        for endpoint in endpoints:
            with self.subTest(endpoint=endpoint):
                with self.assertRaisesRegex(
                    AgentConfigurationError,
                    "AI 模型服务地址无效。",
                ):
                    load_tos_agent_config(
                        {
                            "TOS_AGENT_PROVIDER": "openai-compatible",
                            "TOS_AGENT_BASE_URL": endpoint,
                        }
                    )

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
