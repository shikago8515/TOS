from __future__ import annotations

import sys
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from app.model_protocol import (  # noqa: E402
    build_analysis_request,
    build_connection_request,
    extract_structured_object,
    provider_capabilities,
    validate_chat_completion_envelope,
)


class ModelProtocolTests(unittest.TestCase):
    def test_connection_request_uses_only_common_chat_completion_fields(self) -> None:
        self.assertEqual(
            {
                "model": "model-a",
                "messages": [{"role": "user", "content": "Reply with OK."}],
                "stream": False,
            },
            build_connection_request("model-a"),
        )

    def test_all_built_in_provider_hosts_have_explicit_capability_profiles(self) -> None:
        cases = [
            ("https://api.openai.com/v1/chat/completions", "openai", "max_completion_tokens", True),
            ("https://api.deepseek.com/chat/completions", "deepseek", "max_tokens", True),
            ("https://openrouter.ai/api/v1/chat/completions", "openrouter", "max_tokens", False),
            ("https://generativelanguage.googleapis.com/v1beta/openai/chat/completions", "gemini", "max_tokens", False),
            ("https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions", "qwen", "max_tokens", False),
            ("https://ark.cn-beijing.volces.com/api/v3/chat/completions", "volcengine", "max_tokens", False),
            ("https://api.moonshot.cn/v1/chat/completions", "kimi", "max_tokens", False),
            ("https://open.bigmodel.cn/api/paas/v4/chat/completions", "zhipu", "max_tokens", False),
            ("https://api.siliconflow.cn/v1/chat/completions", "siliconflow", "max_tokens", False),
            ("https://api.groq.com/openai/v1/chat/completions", "groq", "max_completion_tokens", False),
        ]
        for endpoint, vendor, token_field, json_mode in cases:
            with self.subTest(vendor=vendor):
                capabilities = provider_capabilities(endpoint)
                self.assertEqual(vendor, capabilities.vendor)
                body = build_analysis_request(endpoint, "model-a", "Analyze.", "{}")
                self.assertIn(token_field, body)
                self.assertEqual(json_mode, "response_format" in body)
                self.assertNotIn("temperature", body)
                self.assertFalse(body["stream"])

        deepseek = build_analysis_request(
            "https://api.deepseek.com/chat/completions",
            "deepseek-v4-flash",
            "Analyze.",
            "{}",
        )
        self.assertEqual({"type": "disabled"}, deepseek["thinking"])

    def test_dynamic_openrouter_and_custom_endpoints_do_not_force_json_mode(self) -> None:
        for endpoint in (
            "https://openrouter.ai/api/v1/chat/completions",
            "https://models.example/v1/chat/completions",
        ):
            with self.subTest(endpoint=endpoint):
                body = build_analysis_request(endpoint, "dynamic-model", "Analyze.", "{}")
                self.assertNotIn("response_format", body)
                self.assertNotIn("thinking", body)

    def test_structured_parser_accepts_provider_response_variants(self) -> None:
        expected = {"summary": "ok", "suggestions": []}
        cases = [
            {"choices": [{"message": {"content": expected}}]},
            {"choices": [{"message": {"content": '```json\n{"summary":"ok","suggestions":[]}\n```'}}]},
            {"choices": [{"message": {"content": 'Result follows: {"summary":"ok","suggestions":[]} done'}}]},
            {"choices": [{"message": {"content": [{"type": "text", "text": '{"summary":"ok","suggestions":[]}'}]}}]},
            {"choices": [{"message": {"content": "", "tool_calls": [{"function": {"arguments": '{"summary":"ok","suggestions":[]}'}}]}}]},
        ]
        for payload in cases:
            with self.subTest(payload=payload):
                self.assertEqual(expected, extract_structured_object(payload))

    def test_envelope_accepts_reasoning_fields_but_parser_never_treats_reasoning_as_output(self) -> None:
        payload = {
            "choices": [
                {
                    "message": {
                        "content": "",
                        "reasoning_content": '{"summary":"private reasoning"}',
                    }
                }
            ]
        }
        self.assertIn("reasoning_content", validate_chat_completion_envelope(payload))
        self.assertIsNone(extract_structured_object(payload))


if __name__ == "__main__":
    unittest.main()
