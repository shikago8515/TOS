import json
import tempfile
import unittest
from pathlib import Path

import httpx

from modules.tos_agent.config import TosAgentConfig
from modules.tos_agent.model_gateway import (
    MODEL_PROTOCOL_MESSAGE,
    MODEL_UNAVAILABLE_MESSAGE,
    ModelMessage,
    ModelProtocolError,
    ModelUnavailableError,
    ToolCall,
)
from modules.tos_agent.ollama_gateway import (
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

    def test_model_message_is_immutable(self) -> None:
        message = ModelMessage(role="tool", content="已完成", tool_name="inspect_inputs")

        self.assertEqual(message.role, "tool")
        self.assertEqual(message.content, "已完成")
        self.assertEqual(message.tool_name, "inspect_inputs")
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

    def test_chat_preserves_independent_read_only_function_schema(self) -> None:
        tool_schema = {
            "type": "function",
            "function": {
                "name": "inspect_excel_structure",
                "description": "检查 Excel 结构",
                "parameters": {
                    "type": "object",
                    "additionalProperties": False,
                    "required": ["attachment_id"],
                    "properties": {
                        "attachment_id": {
                            "type": "string",
                            "pattern": "^[a-f0-9]{32}$",
                        }
                    },
                },
            },
        }

        self.gateway.chat(
            [ModelMessage(role="user", content="检查附件")],
            [tool_schema],
        )

        payload = json.loads(self.requests[0].content)
        self.assertEqual([tool_schema], payload["tools"])
        self.assertNotIn("call_tool", json.dumps(payload["tools"]))
        self.assertNotIn("anyOf", json.dumps(payload["tools"]))

    def test_chat_preserves_ollama_payload_with_correlation_messages(self) -> None:
        messages = (
            ModelMessage(role="user", content="检查文件"),
            ModelMessage(
                role="assistant",
                content="",
                tool_calls=(
                    ToolCall(
                        name="call_tool",
                        arguments={"tool_name": "inspect_inputs"},
                        call_id="call-1",
                    ),
                ),
            ),
            ModelMessage(
                role="tool",
                content="已完成",
                tool_name="inspect_inputs",
                tool_call_id="call-1",
            ),
        )

        self.gateway.chat(messages, [])

        payload = json.loads(self.requests[0].content)
        self.assertEqual(
            payload["messages"],
            [
                {"role": "user", "content": "检查文件"},
                {"role": "tool", "content": "已完成", "name": "inspect_inputs"},
            ],
        )

    def test_chat_retries_two_connect_errors_then_returns_success(self) -> None:
        attempt_count = 0
        sleep_delays: list[float] = []

        def handler(request: httpx.Request) -> httpx.Response:
            nonlocal attempt_count
            attempt_count += 1
            if attempt_count < 3:
                raise httpx.ConnectError("connection refused", request=request)
            return self._handler(request)

        client = httpx.Client(transport=httpx.MockTransport(handler))
        gateway = OllamaGateway(self.config, client, sleeper=sleep_delays.append)
        try:
            with self.assertLogs("modules.tos_agent.ollama_gateway", level="WARNING") as logs:
                reply = gateway.chat([ModelMessage(role="user", content="检查文件")], [])
        finally:
            client.close()

        self.assertEqual(reply.content, "已检查。")
        self.assertEqual(attempt_count, 3)
        self.assertEqual(sleep_delays, [0.25, 0.75])
        self.assertEqual("\n".join(logs.output).count("code=ollama_chat_retry"), 2)

    def test_chat_retries_http_503_then_returns_success(self) -> None:
        attempt_count = 0
        sleep_delays: list[float] = []

        def handler(request: httpx.Request) -> httpx.Response:
            nonlocal attempt_count
            attempt_count += 1
            if attempt_count == 1:
                return httpx.Response(503, request=request)
            return self._handler(request)

        client = httpx.Client(transport=httpx.MockTransport(handler))
        gateway = OllamaGateway(self.config, client, sleeper=sleep_delays.append)
        try:
            with self.assertLogs("modules.tos_agent.ollama_gateway", level="WARNING") as logs:
                reply = gateway.chat([], [])
        finally:
            client.close()

        self.assertEqual(reply.content, "已检查。")
        self.assertEqual(attempt_count, 2)
        self.assertEqual(sleep_delays, [0.25])
        self.assertIn("status_code=503", "\n".join(logs.output))

    def test_chat_rejects_unknown_or_malformed_tool_arguments_without_leaking_endpoint(self) -> None:
        attempt_count = 0
        sleep_delays: list[float] = []

        def handler(request: httpx.Request) -> httpx.Response:
            nonlocal attempt_count
            attempt_count += 1
            return self._malformed_response(request)

        client = httpx.Client(transport=httpx.MockTransport(handler))
        gateway = OllamaGateway(self.config, client, sleeper=sleep_delays.append)

        try:
            with self.assertLogs("modules.tos_agent.ollama_gateway", level="WARNING") as logs:
                with self.assertRaisesRegex(ModelProtocolError, MODEL_PROTOCOL_MESSAGE) as raised:
                    gateway.chat([], [])
        finally:
            client.close()

        self.assertNotIn("model.example", str(raised.exception))
        self.assertIn("code=ollama_chat_protocol_invalid", "\n".join(logs.output))
        self.assertEqual(attempt_count, 1)
        self.assertEqual(sleep_delays, [])

    def test_chat_stops_after_three_connect_errors_and_keeps_logs_sanitized(self) -> None:
        offline_config = TosAgentConfig(
            enabled=True,
            base_url="http://model.test:11434",
            model_name="qwen3.5:9b",
            timeout_seconds=20.0,
            keep_alive="10m",
            data_dir=Path(self.temp_dir.name),
        )
        attempt_count = 0
        sleep_delays: list[float] = []

        def handler(request: httpx.Request) -> httpx.Response:
            nonlocal attempt_count
            attempt_count += 1
            raise httpx.ConnectError("connection refused", request=request)

        client = httpx.Client(transport=httpx.MockTransport(handler))
        gateway = OllamaGateway(offline_config, client, sleeper=sleep_delays.append)

        try:
            with self.assertLogs("modules.tos_agent.ollama_gateway", level="WARNING") as logs:
                with self.assertRaisesRegex(ModelUnavailableError, MODEL_UNAVAILABLE_MESSAGE) as raised:
                    gateway.chat([], [])
        finally:
            client.close()

        log_output = "\n".join(logs.output)
        self.assertEqual(attempt_count, 3)
        self.assertEqual(sleep_delays, [0.25, 0.75])
        self.assertEqual(log_output.count("code=ollama_chat_retry"), 2)
        self.assertIn("code=ollama_chat_request_failed", log_output)
        self.assertNotIn("model.test", str(raised.exception))
        self.assertIn("error_type=ConnectError", log_output)
        self.assertNotIn("model.test", log_output)

    def test_chat_does_not_retry_http_400(self) -> None:
        attempt_count = 0
        sleep_delays: list[float] = []

        def handler(request: httpx.Request) -> httpx.Response:
            nonlocal attempt_count
            attempt_count += 1
            return httpx.Response(400, request=request)

        client = httpx.Client(transport=httpx.MockTransport(handler))
        gateway = OllamaGateway(self.config, client, sleeper=sleep_delays.append)
        try:
            with self.assertLogs("modules.tos_agent.ollama_gateway", level="WARNING") as logs:
                with self.assertRaisesRegex(ModelUnavailableError, MODEL_UNAVAILABLE_MESSAGE):
                    gateway.chat([], [])
        finally:
            client.close()

        self.assertEqual(attempt_count, 1)
        self.assertEqual(sleep_delays, [])
        self.assertNotIn("code=ollama_chat_retry", "\n".join(logs.output))

    def test_chat_does_not_retry_read_timeout(self) -> None:
        attempt_count = 0
        sleep_delays: list[float] = []

        def handler(request: httpx.Request) -> httpx.Response:
            nonlocal attempt_count
            attempt_count += 1
            raise httpx.ReadTimeout("model response timed out", request=request)

        client = httpx.Client(transport=httpx.MockTransport(handler))
        gateway = OllamaGateway(self.config, client, sleeper=sleep_delays.append)
        try:
            with self.assertLogs("modules.tos_agent.ollama_gateway", level="WARNING") as logs:
                with self.assertRaisesRegex(ModelUnavailableError, MODEL_UNAVAILABLE_MESSAGE):
                    gateway.chat([], [])
        finally:
            client.close()

        self.assertEqual(attempt_count, 1)
        self.assertEqual(sleep_delays, [])
        self.assertNotIn("code=ollama_chat_retry", "\n".join(logs.output))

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
