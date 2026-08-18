from __future__ import annotations

import unittest

from app.analyzer import _analysis_evidence_coverage, _apply_model_analysis
from app.text_quality import clean_user_text, repair_common_mojibake


class AnalysisQualityTests(unittest.TestCase):
    @staticmethod
    def _baseline(*, coverage_status: str = "complete") -> dict[str, object]:
        return {
            "analysisId": "rules-analysis",
            "provider": "rules",
            "summary": "规则分析结论",
            "category": "unknown",
            "confidence": 0.35,
            "suggestions": ["检查失败步骤"],
            "safeToRetry": False,
            "evidence": ["upload step timed out after 30 seconds"],
            "evidenceCoverage": {"status": coverage_status},
            "handoffReady": False,
        }

    def test_repairs_utf8_text_decoded_as_gb18030(self) -> None:
        original = "你好你好"
        corrupted = original.encode("utf-8").decode("gb18030")

        self.assertNotEqual(original, corrupted)
        self.assertEqual(original, repair_common_mojibake(corrupted))

    def test_unrecoverable_replacement_text_uses_readable_fallback(self) -> None:
        self.assertEqual(
            "连接名称",
            clean_user_text("LuenThai ??????", fallback="连接名称"),
        )

    def test_model_citations_are_grounded_and_retry_is_category_gated(self) -> None:
        result = _apply_model_analysis(
            self._baseline(),
            {
                "summary": "输入数据不符合规则",
                "category": "data",
                "confidence": 0.99,
                "safeToRetry": True,
                "evidence": ["invented production outage"],
                "suggestions": ["核对输入文件"],
            },
            analysis_id="model-analysis",
            provider="http-agent",
        )

        self.assertEqual(["upload step timed out after 30 seconds"], result["evidence"])
        self.assertLessEqual(result["confidence"], 0.7)
        self.assertFalse(result["safeToRetry"])
        self.assertEqual("operator_review", result["actionability"]["recommendedAction"])
        self.assertEqual("analysis_not_grounded", result["stopReason"])
        self.assertEqual("partial", result["analysisQuality"]["status"])
        self.assertIn(
            "model_citations_not_grounded",
            result["analysisQuality"]["warnings"],
        )

    def test_incomplete_evidence_caps_confidence_and_blocks_handoff(self) -> None:
        result = _apply_model_analysis(
            self._baseline(coverage_status="partial"),
            {
                "summary": "依赖服务暂时不可用",
                "category": "network",
                "confidence": 0.96,
                "safeToRetry": True,
                "evidence": ["upload step timed out after 30 seconds"],
            },
            analysis_id="model-analysis",
            provider="http-agent",
        )

        self.assertLessEqual(result["confidence"], 0.6)
        self.assertTrue(result["safeToRetry"])
        self.assertFalse(result["handoffReady"])
        self.assertEqual("collect_more_evidence", result["actionability"]["recommendedAction"])
        self.assertIn("evidence_incomplete", result["analysisQuality"]["warnings"])

    def test_server_execution_uses_diagnostic_bundle_without_desktop_probe(self) -> None:
        coverage = _analysis_evidence_coverage(
            [{"extensions": {"executionLocation": "server"}}],
            [{"bundleId": "server-diagnostic-1", "logs": [{"message": "source error"}]}],
        )

        self.assertEqual("complete", coverage["status"])
        self.assertEqual("not_applicable", coverage["localProbe"])
        self.assertEqual([], coverage["missing"])

    def test_desktop_execution_still_requires_local_helper_evidence(self) -> None:
        coverage = _analysis_evidence_coverage(
            [{"extensions": {"executionLocation": "desktop"}}],
            [{"bundleId": "desktop-diagnostic-1"}],
        )

        self.assertEqual("partial", coverage["status"])
        self.assertEqual("missing", coverage["localProbe"])
        self.assertIn("local_helper_logs", coverage["missing"])


if __name__ == "__main__":
    unittest.main()
