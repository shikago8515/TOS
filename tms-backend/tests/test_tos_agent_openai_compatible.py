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
from modules.tos_agent.openai_compatible_gateway import OpenAICompatibleGateway


class TosAgentOpenAICompatibleGatewayTest(unittest.TestCase):
    def setUp(self) -> None:
        self.temp_dir = tempfile.TemporaryDirectory()
        self.config = self._config()
        self.requests: list[httpx.Request] = []
        self.client = httpx.Client(transport=httpx.MockTransport(self._handler))
        clock_values = iter((10.0, 10.123))
        self.gateway = OpenAICompatibleGateway(
            self.config,
            client=self.client,
            clock=lambda: next(clock_values),
        )

    def tearDown(self) -> None:
        self.client.close()
        self.temp_dir.cleanup()

    def test_health_requires_configured_model_in_models_response(self) -> None:
        health = self.gateway.health()

        self.assertTrue(health.reachable)
        self.assertEqual("openai-compatible", health.version)
        self.assertEqual("qwen3.5:9b", health.model_name)
        self.assertEqual("AI 模型服务可用。", health.message)
        self.assertEqual("/v1/models", self.requests[0].url.path)

    def test_health_reports_unavailable_when_configured_model_is_missing(self) -> None:
        def handler(request: httpx.Request) -> httpx.Response:
            return httpx.Response(
                200,
                json={"data": [{"id": "another-model"}]},
                request=request,
            )

        client = httpx.Client(transport=httpx.MockTransport(handler))
        gateway = OpenAICompatibleGateway(self.config, client=client)
        try:
            with self.assertLogs(
                "modules.tos_agent.openai_compatible_gateway",
                level="WARNING",
            ) as logs:
                health = gateway.health()
        finally:
            client.close()

        self.assertFalse(health.reachable)
        self.assertEqual("", health.version)
        self.assertEqual("qwen3.5:9b", health.model_name)
        self.assertEqual(MODEL_UNAVAILABLE_MESSAGE, health.message)
        self.assertIn(
            "code=openai_compatible_health_request_failed",
            "\n".join(logs.output),
        )

    def test_chat_sends_openai_payload_without_ollama_fields(self) -> None:
        tool_schema = {
            "type": "function",
            "function": {
                "name": "respond",
                "parameters": {"type": "object"},
            },
        }

        reply = self.gateway.chat(
            [ModelMessage(role="user", content="检查文件")],
            [tool_schema],
        )

        payload = json.loads(self.requests[-1].content)
        self.assertEqual("/v1/chat/completions", self.requests[-1].url.path)
        self.assertEqual("qwen3.5:9b", payload["model"])
        self.assertEqual(
            [{"role": "user", "content": "检查文件"}],
            payload["messages"],
        )
        self.assertEqual([tool_schema], payload["tools"])
        self.assertEqual("required", payload["tool_choice"])
        self.assertFalse(payload["stream"])
        self.assertEqual(0, payload["temperature"])
        self.assertEqual(384, payload["max_tokens"])
        self.assertNotIn("think", payload)
        self.assertNotIn("keep_alive", payload)
        self.assertNotIn("options", payload)
        self.assertEqual("已检查。", reply.content)
        self.assertEqual("call_tool", reply.tool_calls[0].name)
        self.assertEqual("call-1", reply.tool_calls[0].call_id)
        self.assertEqual(
            {"tool_name": "inspect_inputs"},
            reply.tool_calls[0].arguments,
        )
        self.assertEqual(123, reply.total_duration_ms)
        self.assertEqual(12, reply.prompt_tokens)
        self.assertEqual(3, reply.completion_tokens)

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

        payload = json.loads(self.requests[-1].content)
        self.assertEqual([tool_schema], payload["tools"])
        self.assertNotIn("call_tool", json.dumps(payload["tools"]))
        self.assertNotIn("anyOf", json.dumps(payload["tools"]))

    def test_chat_serializes_assistant_tool_call_and_correlated_tool_result(self) -> None:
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

        payload = json.loads(self.requests[-1].content)
        self.assertEqual(
            {
                "role": "assistant",
                "content": None,
                "tool_calls": [
                    {
                        "id": "call-1",
                        "type": "function",
                        "function": {
                            "name": "call_tool",
                            "arguments": '{"tool_name":"inspect_inputs"}',
                        },
                    }
                ],
            },
            payload["messages"][-2],
        )
        self.assertEqual(
            {
                "role": "tool",
                "tool_call_id": "call-1",
                "content": "已完成",
            },
            payload["messages"][-1],
        )

    def test_uncorrelated_tool_observation_becomes_labeled_user_context(self) -> None:
        messages = (
            ModelMessage(
                role="tool",
                content="已完成",
                tool_name="inspect_inputs",
            ),
            ModelMessage(role="tool", content="无名称"),
        )

        self.gateway.chat(messages, [])

        payload = json.loads(self.requests[-1].content)
        self.assertEqual(
            [
                {
                    "role": "user",
                    "content": "工具观察（inspect_inputs）：\n已完成",
                },
                {
                    "role": "user",
                    "content": "工具观察（unknown）：\n无名称",
                },
            ],
            payload["messages"],
        )

    def test_api_key_is_optional_and_never_logged(self) -> None:
        self.gateway.chat([], [])
        self.assertNotIn("Authorization", self.requests[-1].headers)

        api_key = "test-private-api-key"
        keyed_config = self._config(api_key=api_key)
        keyed_requests: list[httpx.Request] = []

        def handler(request: httpx.Request) -> httpx.Response:
            keyed_requests.append(request)
            return httpx.Response(401, request=request)

        client = httpx.Client(transport=httpx.MockTransport(handler))
        gateway = OpenAICompatibleGateway(keyed_config, client=client, clock=lambda: 0.0)
        try:
            with self.assertLogs(
                "modules.tos_agent.openai_compatible_gateway",
                level="WARNING",
            ) as logs:
                with self.assertRaisesRegex(
                    ModelUnavailableError,
                    MODEL_UNAVAILABLE_MESSAGE,
                ):
                    gateway.chat([], [])
        finally:
            client.close()

        self.assertEqual(
            f"Bearer {api_key}",
            keyed_requests[0].headers["Authorization"],
        )
        self.assertNotIn(api_key, "\n".join(logs.output))

    def test_null_content_becomes_empty_string(self) -> None:
        def handler(request: httpx.Request) -> httpx.Response:
            return self._chat_response(request, content=None, tool_calls=[])

        client = httpx.Client(transport=httpx.MockTransport(handler))
        gateway = OpenAICompatibleGateway(
            self.config,
            client=client,
            clock=lambda: 0.0,
        )
        try:
            reply = gateway.chat([], [])
        finally:
            client.close()

        self.assertEqual("", reply.content)

    def test_string_and_object_arguments_are_normalized(self) -> None:
        tool_calls = [
            {
                "id": "call-string",
                "type": "function",
                "function": {
                    "name": "first_tool",
                    "arguments": '{"value":1}',
                },
            },
            {
                "id": "call-object",
                "type": "function",
                "function": {
                    "name": "second_tool",
                    "arguments": {"value": 2},
                },
            },
        ]

        def handler(request: httpx.Request) -> httpx.Response:
            return self._chat_response(request, tool_calls=tool_calls)

        client = httpx.Client(transport=httpx.MockTransport(handler))
        gateway = OpenAICompatibleGateway(
            self.config,
            client=client,
            clock=lambda: 0.0,
        )
        try:
            reply = gateway.chat([], [])
        finally:
            client.close()

        self.assertEqual({"value": 1}, reply.tool_calls[0].arguments)
        self.assertEqual({"value": 2}, reply.tool_calls[1].arguments)

    def test_malformed_arguments_raise_protocol_error(self) -> None:
        malformed_tool_calls = [
            {
                "id": "call-1",
                "type": "function",
                "function": {"name": "call_tool", "arguments": "[]"},
            }
        ]

        def handler(request: httpx.Request) -> httpx.Response:
            return self._chat_response(request, tool_calls=malformed_tool_calls)

        client = httpx.Client(transport=httpx.MockTransport(handler))
        gateway = OpenAICompatibleGateway(
            self.config,
            client=client,
            clock=lambda: 0.0,
        )
        try:
            with self.assertLogs(
                "modules.tos_agent.openai_compatible_gateway",
                level="WARNING",
            ) as logs:
                with self.assertRaisesRegex(
                    ModelProtocolError,
                    MODEL_PROTOCOL_MESSAGE,
                ):
                    gateway.chat([], [])
        finally:
            client.close()

        self.assertIn(
            "code=openai_compatible_chat_protocol_invalid",
            "\n".join(logs.output),
        )

    def test_missing_tool_call_id_raises_protocol_error(self) -> None:
        tool_calls = [
            {
                "type": "function",
                "function": {"name": "call_tool", "arguments": "{}"},
            }
        ]

        def handler(request: httpx.Request) -> httpx.Response:
            return self._chat_response(request, tool_calls=tool_calls)

        client = httpx.Client(transport=httpx.MockTransport(handler))
        gateway = OpenAICompatibleGateway(
            self.config,
            client=client,
            clock=lambda: 0.0,
        )
        try:
            with self.assertLogs(
                "modules.tos_agent.openai_compatible_gateway",
                level="WARNING",
            ):
                with self.assertRaisesRegex(
                    ModelProtocolError,
                    MODEL_PROTOCOL_MESSAGE,
                ):
                    gateway.chat([], [])
        finally:
            client.close()

    def test_connect_and_503_errors_use_existing_retry_schedule(self) -> None:
        attempt_count = 0
        sleep_delays: list[float] = []

        def handler(request: httpx.Request) -> httpx.Response:
            nonlocal attempt_count
            attempt_count += 1
            if attempt_count == 1:
                raise httpx.ConnectError("connection refused", request=request)
            if attempt_count == 2:
                return httpx.Response(503, request=request)
            return self._chat_response(request)

        client = httpx.Client(transport=httpx.MockTransport(handler))
        gateway = OpenAICompatibleGateway(
            self.config,
            client=client,
            sleeper=sleep_delays.append,
            clock=lambda: 0.0,
        )
        try:
            with self.assertLogs(
                "modules.tos_agent.openai_compatible_gateway",
                level="WARNING",
            ) as logs:
                reply = gateway.chat([], [])
        finally:
            client.close()

        self.assertEqual("已检查。", reply.content)
        self.assertEqual(3, attempt_count)
        self.assertEqual([0.25, 0.75], sleep_delays)
        self.assertEqual(
            2,
            "\n".join(logs.output).count("code=openai_compatible_chat_retry"),
        )

    def test_400_401_403_429_and_read_timeout_are_not_retried(self) -> None:
        cases: tuple[int | str, ...] = (400, 401, 403, 429, "read-timeout")
        for case in cases:
            with self.subTest(case=case):
                attempt_count = 0
                sleep_delays: list[float] = []

                def handler(request: httpx.Request) -> httpx.Response:
                    nonlocal attempt_count
                    attempt_count += 1
                    if case == "read-timeout":
                        raise httpx.ReadTimeout("timed out", request=request)
                    return httpx.Response(case, request=request)

                client = httpx.Client(transport=httpx.MockTransport(handler))
                gateway = OpenAICompatibleGateway(
                    self.config,
                    client=client,
                    sleeper=sleep_delays.append,
                    clock=lambda: 0.0,
                )
                try:
                    with self.assertLogs(
                        "modules.tos_agent.openai_compatible_gateway",
                        level="WARNING",
                    ) as logs:
                        with self.assertRaisesRegex(
                            ModelUnavailableError,
                            MODEL_UNAVAILABLE_MESSAGE,
                        ):
                            gateway.chat([], [])
                finally:
                    client.close()

                self.assertEqual(1, attempt_count)
                self.assertEqual([], sleep_delays)
                self.assertNotIn(
                    "code=openai_compatible_chat_retry",
                    "\n".join(logs.output),
                )

    def test_negative_elapsed_time_is_clamped_to_zero(self) -> None:
        clock_values = iter((10.0, 9.0))
        gateway = OpenAICompatibleGateway(
            self.config,
            client=self.client,
            clock=lambda: next(clock_values),
        )

        reply = gateway.chat([], [])

        self.assertEqual(0, reply.total_duration_ms)

    def test_close_does_not_close_injected_client(self) -> None:
        self.gateway.close()

        self.assertFalse(self.client.is_closed)

    def _config(self, api_key: str | None = None) -> TosAgentConfig:
        return TosAgentConfig(
            enabled=True,
            base_url="https://model.example/v1",
            model_name="qwen3.5:9b",
            timeout_seconds=20.0,
            keep_alive="10m",
            data_dir=Path(self.temp_dir.name),
            provider="openai-compatible",
            api_key=api_key,
        )

    def _handler(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        if request.url.path == "/v1/models":
            return httpx.Response(
                200,
                json={"data": [{"id": "qwen3.5:9b"}]},
                request=request,
            )
        if request.url.path == "/v1/chat/completions":
            return self._chat_response(request)
        return httpx.Response(404, request=request)

    @staticmethod
    def _chat_response(
        request: httpx.Request,
        *,
        content: str | None = "已检查。",
        tool_calls: list[dict[str, object]] | None = None,
    ) -> httpx.Response:
        resolved_tool_calls = tool_calls
        if resolved_tool_calls is None:
            resolved_tool_calls = [
                {
                    "id": "call-1",
                    "type": "function",
                    "function": {
                        "name": "call_tool",
                        "arguments": '{"tool_name":"inspect_inputs"}',
                    },
                }
            ]
        return httpx.Response(
            200,
            json={
                "choices": [
                    {
                        "message": {
                            "role": "assistant",
                            "content": content,
                            "tool_calls": resolved_tool_calls,
                        }
                    }
                ],
                "usage": {"prompt_tokens": 12, "completion_tokens": 3},
            },
            request=request,
        )
