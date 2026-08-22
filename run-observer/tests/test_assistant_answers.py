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
