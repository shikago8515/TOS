import json
import tempfile
import unittest
from pathlib import Path

import httpx

from modules.tos_agent.config import TosAgentConfig
from modules.tos_agent.ollama_gateway import (
    MODEL_PROTOCOL_MESSAGE,
    MODEL_UNAVAILABLE_MESSAGE,
    ModelMessage,
    ModelProtocolError,
    ModelUnavailableError,
    OllamaGateway,
)


class TosAgentOllamaGatewayTest(unittest.TestCase):
    def setUp(self) -> None:
        self.temp_dir = tempfile.TemporaryDirectory()
        self.config = TosAgentConfig(
            enabled=True,
            base_url="http://model.example:11434",
            model_name="qwen3.5:9b",
            timeout_seconds=20.0,
            keep_alive="10m",
            data_dir=Path(self.temp_dir.name),
        )
        self.requests: list[httpx.Request] = []
        self.client = httpx.Client(transport=httpx.MockTransport(self._handler))
        self.gateway = OllamaGateway(self.config, client=self.client)

    def tearDown(self) -> None:
        self.client.close()
        self.temp_dir.cleanup()

    def test_model_message_is_immutable_and_adds_tool_name_only_for_tool_messages(self) -> None:
        message = ModelMessage(role="tool", content="已完成", tool_name="inspect_inputs")

        self.assertEqual(
            message.to_ollama(),
            {"role": "tool", "content": "已完成", "name": "inspect_inputs"},
        )
        with self.assertRaises(AttributeError):
            message.content = "changed"  # type: ignore[misc]

    def test_chat_sends_controlled_payload_and_normalizes_tool_call(self) -> None:
        tool_schema = {
            "type": "function",
            "function": {"name": "inspect_inputs", "parameters": {"type": "object"}},
        }
        messages = [ModelMessage(role="user", content="检查文件")]

        reply = self.gateway.chat(messages, [tool_schema])

        self.assertEqual(reply.content, "已检查。")
        self.assertEqual(reply.tool_calls[0].name, "inspect_inputs")
        self.assertEqual(reply.tool_calls[0].arguments, {"input_set_id": "run-files"})
        self.assertEqual(reply.total_duration_ms, 123)
        self.assertEqual(reply.prompt_tokens, 12)
        self.assertEqual(reply.completion_tokens, 3)
        payload = json.loads(self.requests[0].content)
        self.assertEqual(payload["model"], "qwen3.5:9b")
        self.assertFalse(payload["stream"])
        self.assertFalse(payload["think"])
        self.assertEqual(payload["keep_alive"], "10m")
        self.assertEqual(
            payload["options"],
            {"temperature": 0, "seed": 0, "num_predict": 384},
        )
        self.assertEqual(payload["messages"], [{"role": "user", "content": "检查文件"}])
        self.assertEqual(payload["tools"], [tool_schema])

    def test_chat_rejects_unknown_or_malformed_tool_arguments_without_leaking_endpoint(self) -> None:
        client = httpx.Client(transport=httpx.MockTransport(self._malformed_response))
        gateway = OllamaGateway(self.config, client)

        try:
            with self.assertLogs("modules.tos_agent.ollama_gateway", level="WARNING") as logs:
                with self.assertRaisesRegex(ModelProtocolError, MODEL_PROTOCOL_MESSAGE) as raised:
                    gateway.chat([], [])
        finally:
            client.close()

        self.assertNotIn("model.example", str(raised.exception))
        self.assertIn("code=ollama_chat_protocol_invalid", "\n".join(logs.output))

    def test_chat_maps_transport_failure_to_fixed_public_error_and_sanitized_log(self) -> None:
        offline_config = TosAgentConfig(
            enabled=True,
            base_url="http://user:password@model.test:11434",
            model_name="qwen3.5:9b",
            timeout_seconds=20.0,
            keep_alive="10m",
            data_dir=Path(self.temp_dir.name),
        )
        client = httpx.Client(transport=httpx.MockTransport(self._offline_response))
        gateway = OllamaGateway(offline_config, client)

        try:
            with self.assertLogs("modules.tos_agent.ollama_gateway", level="WARNING") as logs:
                with self.assertRaisesRegex(ModelUnavailableError, MODEL_UNAVAILABLE_MESSAGE) as raised:
                    gateway.chat([], [])
        finally:
            client.close()

        log_output = "\n".join(logs.output)
        self.assertNotIn("model.test", str(raised.exception))
        self.assertIn("code=ollama_chat_request_failed", log_output)
        self.assertIn("error_type=ConnectError", log_output)
        self.assertNotIn("model.test", log_output)
        self.assertNotIn("password", log_output)

    def test_health_returns_fixed_unavailable_status_on_protocol_failure(self) -> None:
        client = httpx.Client(transport=httpx.MockTransport(self._bad_health_response))
        gateway = OllamaGateway(self.config, client)

        try:
            with self.assertLogs("modules.tos_agent.ollama_gateway", level="WARNING") as logs:
                health = gateway.health()
        finally:
            client.close()

        self.assertFalse(health.reachable)
        self.assertEqual(health.version, "")
        self.assertEqual(health.model_name, "qwen3.5:9b")
        self.assertEqual(health.message, MODEL_UNAVAILABLE_MESSAGE)
        self.assertIn("code=ollama_health_request_failed", "\n".join(logs.output))

    def test_close_does_not_close_injected_client(self) -> None:
        self.gateway.close()

        self.assertFalse(self.client.is_closed)

    def _handler(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        if request.url.path == "/api/version":
            return httpx.Response(200, json={"version": "0.6.2"})
        if request.url.path == "/api/chat":
            return httpx.Response(
                200,
                json={
                    "message": {
                        "content": "已检查。",
                        "tool_calls": [
                            {
                                "function": {
                                    "name": "inspect_inputs",
                                    "arguments": '{"input_set_id": "run-files"}',
                                }
                            }
                        ],
                    },
                    "total_duration": 123_000_000,
                    "prompt_eval_count": 12,
                    "eval_count": 3,
                },
            )
        return httpx.Response(404, request=request)

    @staticmethod
    def _malformed_response(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json={
                "message": {
                    "content": "",
                    "tool_calls": [{"function": {"name": "inspect_inputs", "arguments": "[]"}}],
                }
            },
        )

    @staticmethod
    def _offline_response(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("connection refused", request=request)

    @staticmethod
    def _bad_health_response(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"version": 6})
