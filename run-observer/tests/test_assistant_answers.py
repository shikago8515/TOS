from __future__ import annotations

import sys
import unittest
from pathlib import Path
from unittest.mock import Mock, patch


ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from app.analyzer import HttpAgentAnalyzer, RuleAnalyzer  # noqa: E402
from app.incident_analyzer import HttpIncidentAnalyzer, RuleIncidentAnalyzer  # noqa: E402


def model_response(answer: str, evidence: list[str]) -> Mock:
    response = Mock()
    response.raise_for_status.return_value = None
    response.json.return_value = {"answer": answer, "evidence": evidence}
    return response


class AssistantAnswerTests(unittest.TestCase):
    def test_monitor_free_chat_uses_configured_model_and_reports_usage(self) -> None:
        analyzer = HttpAgentAnalyzer(
            "https://api.deepseek.com/chat/completions",
            "secret-key",
            "deepseek-v4-flash",
            RuleAnalyzer(),
        )
        response = Mock()
        response.raise_for_status.return_value = None
        response.json.return_value = {
            "route": "conversation",
            "answer": "2",
            "usage": {
                "prompt_tokens": 23,
                "completion_tokens": 2,
                "total_tokens": 25,
            },
        }
        with patch("app.analyzer.post_model_json", return_value=response) as call:
            result = analyzer.plan_monitor_turn(
                "给我计算 1+1",
                [{"role": "assistant", "content": "我们继续。"}],
            )

        self.assertTrue(result["ok"])
        self.assertEqual("conversation", result["route"])
        self.assertEqual("2", result["answer"])
        self.assertEqual("deepseek", result["provider"])
        self.assertEqual("deepseek-v4-flash", result["model"])
        self.assertEqual(25, result["usage"]["totalTokens"])
        request = call.call_args.kwargs["payload"]
        self.assertEqual("deepseek-v4-flash", request["model"])
        self.assertNotIn("secret-key", str(request))

    def test_monitor_model_failure_is_not_replaced_by_rule_answer(self) -> None:
        analyzer = HttpAgentAnalyzer(
            "https://api.deepseek.com/chat/completions",
            "secret-key",
            "deepseek-v4-flash",
            RuleAnalyzer(),
        )
        with patch(
            "app.analyzer.post_model_json", side_effect=RuntimeError("provider down")
        ):
            result = analyzer.plan_monitor_turn("给我计算 1+1", [])

        self.assertFalse(result["ok"])
        self.assertEqual("failed", result["status"])
        self.assertEqual("model_failed", result["reason"])
        self.assertNotIn("answer", result)

    def test_monitor_agent_step_uses_real_model_with_bounded_read_only_catalog(self) -> None:
        analyzer = HttpAgentAnalyzer(
            "https://api.deepseek.com/chat/completions",
            "secret-key",
            "deepseek-v4-flash",
            RuleAnalyzer(),
        )
        response = Mock()
        response.raise_for_status.return_value = None
        response.json.return_value = {
            "choices": [
                {
                    "message": {
                        "content": (
                            '{"action":"tool","tool":"list_user_runs",'
                            '"arguments":{}}'
                        )
                    }
                }
            ],
            "usage": {"total_tokens": 31},
        }
        schemas = [
            {
                "name": "list_user_runs",
                "description": "服务端锁定范围内的最近运行",
                "parameters": {
                    "type": "object",
                    "properties": {},
                    "additionalProperties": False,
                },
            }
        ]
        with patch("app.analyzer.post_model_json", return_value=response) as call:
            result = analyzer.monitor_agent_step(
                "列出最近运行",
                [{"role": "assistant", "content": "上一轮已完成。"}],
                schemas,
                {"scope": {"subjectSelected": True}, "toolResults": []},
                1,
            )

        self.assertTrue(result["ok"])
        self.assertEqual("tool", result["action"])
        self.assertEqual("list_user_runs", result["tool"])
        self.assertEqual(31, result["usage"]["totalTokens"])
        request_text = str(call.call_args.kwargs["payload"])
        self.assertIn("list_user_runs", request_text)
        self.assertIn("上一轮已完成", request_text)
        self.assertNotIn("secret-key", request_text)

    def test_helper_evidence_model_requires_an_exact_grounded_citation(self) -> None:
        analyzer = HttpAgentAnalyzer(
            "https://api.deepseek.com/chat/completions",
            "secret-key",
            "deepseek-v4-flash",
            RuleAnalyzer(),
        )
        response = Mock()
        response.raise_for_status.return_value = None
        response.json.return_value = {
            "answer": "页面超时。",
            "evidence": ["fabricated citation"],
        }
        with patch("app.analyzer.post_model_json", return_value=response):
            result = analyzer.answer_helper_evidence(
                "为什么失败？",
                {"runId": "run-1"},
                [],
                [{"logs": [{"message": "browser timed out after 30s"}]}],
            )

        self.assertFalse(result["ok"])
        self.assertEqual("model_ungrounded", result["reason"])
        self.assertEqual([], result["evidence"])

    def test_incident_model_answer_survives_paraphrased_citations(self) -> None:
        analyzer = HttpIncidentAnalyzer(
            "https://model.example/chat/completions", "secret-key", "model-a", RuleIncidentAnalyzer()
        )
        snapshot = {
            "sourceSystem": "tos", "environment": "local", "fingerprint": "f" * 64,
            "component": "backend", "kind": "backend.http_5xx", "severity": "error",
            "message": "GET /api/report returned HTTP 503", "occurrenceCount": 1,
        }
        occurrences = [{"message": "upstream connection refused", "details": {}}]
        with patch(
            "app.incident_analyzer.post_model_json",
            return_value=model_response("上游报表服务未启动，请先恢复服务后重试。", ["上游服务不可用"]),
        ):
            answer = analyzer.answer_incident("为什么失败？", snapshot, occurrences, [])

        self.assertEqual("incident-http-agent", answer["provider"])
        self.assertIn("上游报表服务未启动", answer["answer"])
        self.assertTrue(answer["evidence"])
        self.assertNotIn("上游服务不可用", answer["evidence"])

    def test_run_model_answer_survives_paraphrased_citations(self) -> None:
        analyzer = HttpAgentAnalyzer(
            "https://model.example/chat/completions", "secret-key", "model-a", RuleAnalyzer()
        )
        snapshot = {
            "sourceSystem": "tos", "environment": "local", "runId": "run-1",
            "attemptId": "attempt-1", "status": "failed", "message": "browser timed out",
        }
        with patch(
            "app.analyzer.post_model_json",
            return_value=model_response("页面加载超时，建议确认网络后再重试。", ["页面响应较慢"]),
        ):
            answer = analyzer.answer("为什么失败？", snapshot, [], [], [])

        self.assertEqual("http-agent", answer["provider"])
        self.assertIn("页面加载超时", answer["answer"])
        self.assertEqual(["browser timed out"], answer["evidence"])


if __name__ == "__main__":
    unittest.main()
