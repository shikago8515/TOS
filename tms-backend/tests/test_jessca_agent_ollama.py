import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import httpx

from modules.jessca_agent.config import JesscaAgentConfig, load_jessca_agent_config
from modules.jessca_agent.ollama_gateway import ModelProtocolError, ModelUnavailableError, OllamaGateway


class OllamaGatewayTest(unittest.TestCase):
    def test_config_normalizes_trailing_slash_from_base_url(self) -> None:
        config = JesscaAgentConfig(
            enabled=True,
            base_url="http://model.example:11434/",
            model_name="qwen3.5:9b",
            timeout_seconds=20.0,
            keep_alive="10m",
            data_dir=Path("data"),
        )

        self.assertEqual(config.base_url, "http://model.example:11434")

    @patch("modules.jessca_agent.config.get_settings", return_value={})
    def test_load_config_defaults_to_disabled_when_agent_settings_are_missing(self, mock_get_settings: object) -> None:
        config = load_jessca_agent_config()

        self.assertFalse(config.enabled)
        self.assertEqual(config.base_url, "")
        self.assertEqual(config.model_name, "")
        self.assertEqual(config.timeout_seconds, 20.0)
        self.assertEqual(config.keep_alive, "10m")

    def setUp(self) -> None:
        self.temp_dir = tempfile.TemporaryDirectory()
        self.config = JesscaAgentConfig(
            enabled=True,
            base_url="http://model.example:11434",
            model_name="qwen3.5:9b",
            timeout_seconds=20.0,
            keep_alive="10m",
            data_dir=Path(self.temp_dir.name),
        )
        self.tool_schema = {
            "type": "function",
            "function": {
                "name": "inspect_jessca_inputs",
                "description": "检查 Jessca 输入文件。",
                "parameters": {"type": "object", "properties": {}},
            },
        }
        self.requests: list[httpx.Request] = []
        self.return_json_tool_arguments = False
        self.client = httpx.Client(transport=httpx.MockTransport(self._handler))
        self.gateway = OllamaGateway(self.config, client=self.client)
        self.invalid_client = httpx.Client(transport=httpx.MockTransport(self._invalid_handler))
        self.invalid_gateway = OllamaGateway(self.config, client=self.invalid_client)
        offline_config = JesscaAgentConfig(
            enabled=True,
            base_url="http://user:password@model.test:11434",
            model_name="qwen3.5:9b",
            timeout_seconds=20.0,
            keep_alive="10m",
            data_dir=Path(self.temp_dir.name),
        )
        self.offline_client = httpx.Client(transport=httpx.MockTransport(self._offline_handler))
        self.offline_gateway = OllamaGateway(offline_config, client=self.offline_client)
        self.failed_client = httpx.Client(transport=httpx.MockTransport(self._failed_handler))
        self.failed_gateway = OllamaGateway(offline_config, client=self.failed_client)

    def tearDown(self) -> None:
        self.client.close()
        self.invalid_gateway.close()
        self.offline_gateway.close()
        self.failed_gateway.close()
        self.invalid_client.close()
        self.offline_client.close()
        self.failed_client.close()
        self.temp_dir.cleanup()

    def test_chat_normalizes_standard_tool_call(self) -> None:
        messages = [{"role": "user", "content": "检查文件"}]

        reply = self.gateway.chat(messages=messages, tools=[self.tool_schema])

        self.assertEqual(reply.tool_calls[0].name, "inspect_jessca_inputs")
        self.assertEqual(reply.tool_calls[0].arguments, {"input_set_id": "run-files"})
        payload = json.loads(self.requests[0].content)
        self.assertEqual(payload["model"], "qwen3.5:9b")
        self.assertFalse(payload["stream"])
        self.assertFalse(payload["think"])
        self.assertEqual(payload["keep_alive"], "10m")
        self.assertEqual(payload["options"]["temperature"], 0)
        self.assertEqual(payload["options"]["num_predict"], 256)
        self.assertEqual(payload["messages"], messages)
        self.assertEqual(payload["tools"], [self.tool_schema])

    def test_chat_rejects_non_json_tool_arguments(self) -> None:
        with self.assertRaises(ModelProtocolError):
            self.invalid_gateway.chat(messages=[], tools=[self.tool_schema])

    def test_chat_normalizes_json_string_tool_arguments(self) -> None:
        self.return_json_tool_arguments = True

        reply = self.gateway.chat(messages=[], tools=[self.tool_schema])

        self.assertEqual(reply.tool_calls[0].arguments, {"input_set_id": "run-files"})

    def test_health_connection_failure_logs_only_fixed_code_and_exception_type(self) -> None:
        with self.assertLogs("modules.jessca_agent.ollama_gateway", level="WARNING") as logs:
            health = self.offline_gateway.health()

        self.assertFalse(health.reachable)
        self._assert_sanitized_http_error_log(logs.output, "ollama_health_request_failed", "ConnectError")

    def test_health_http_500_logs_only_fixed_code_and_exception_type(self) -> None:
        with self.assertLogs("modules.jessca_agent.ollama_gateway", level="WARNING") as logs:
            health = self.failed_gateway.health()

        self.assertFalse(health.reachable)
        self._assert_sanitized_http_error_log(logs.output, "ollama_health_request_failed", "HTTPStatusError")

    def test_chat_connection_failure_logs_only_fixed_code_and_exception_type(self) -> None:
        with self.assertLogs("modules.jessca_agent.ollama_gateway", level="WARNING") as logs:
            with self.assertRaises(ModelUnavailableError):
                self.offline_gateway.chat(messages=[], tools=[])

        self._assert_sanitized_http_error_log(logs.output, "ollama_chat_request_failed", "ConnectError")

    def test_chat_http_500_logs_only_fixed_code_and_exception_type(self) -> None:
        with self.assertLogs("modules.jessca_agent.ollama_gateway", level="WARNING") as logs:
            with self.assertRaises(ModelUnavailableError):
                self.failed_gateway.chat(messages=[], tools=[])

        self._assert_sanitized_http_error_log(logs.output, "ollama_chat_request_failed", "HTTPStatusError")

    def _assert_sanitized_http_error_log(
        self,
        log_output: list[str],
        error_code: str,
        error_type: str,
    ) -> None:
        message = "\n".join(log_output)
        self.assertIn(f"code={error_code}", message)
        self.assertIn(f"error_type={error_type}", message)
        self.assertNotIn("model.test", message)
        self.assertNotIn("user", message)
        self.assertNotIn("password", message)
        self.assertNotIn("http://user:password@model.test:11434", message)

    def _handler(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        if request.url.path == "/api/version":
            return httpx.Response(200, json={"version": "0.6.2"})
        if request.url.path == "/api/chat":
            tool_arguments: object = {"input_set_id": "run-files"}
            if self.return_json_tool_arguments:
                tool_arguments = '{"input_set_id": "run-files"}'
            return httpx.Response(
                200,
                json={
                    "message": {
                        "content": "已检查。",
                        "tool_calls": [
                            {
                                "function": {
                                    "name": "inspect_jessca_inputs",
                                    "arguments": tool_arguments,
                                }
                            }
                        ],
                    },
                    "total_duration": 123_000_000,
                    "prompt_eval_count": 12,
                    "eval_count": 3,
                },
            )
        return httpx.Response(404)

    @staticmethod
    def _invalid_handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json={
                "message": {
                    "content": "",
                    "tool_calls": [
                        {
                            "function": {
                                "name": "inspect_jessca_inputs",
                                "arguments": "not-json",
                            }
                        }
                    ],
                }
            },
        )

    @staticmethod
    def _offline_handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("connection refused", request=request)

    @staticmethod
    def _failed_handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(500, request=request)
