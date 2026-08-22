from __future__ import annotations

import sys
import unittest
import uuid
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from app.analysis_policy import (  # noqa: E402
    AnalysisPolicy,
    OutcomeCategory,
    classify_incident_outcome,
    classify_run_outcome,
)
from app.analyzer import RuleAnalyzer  # noqa: E402
from app.contracts import RunEvent  # noqa: E402
from app.service import ObserverService, RunAnalysisNotAllowed  # noqa: E402
from app.store import MemoryEventStore  # noqa: E402


def event(event_type: str, sequence: int, payload: dict | None = None) -> RunEvent:
    return RunEvent.model_validate(
        {
            "schemaVersion": "1.0",
            "eventId": str(uuid.uuid4()),
            "source": {
                "system": "tos",
                "instanceId": "desktop-a",
                "environment": "test",
            },
            "run": {
                "runId": "run-policy-1",
                "moduleId": "shipping",
                "attemptId": "attempt-1",
            },
            "scope": {"tenantId": "tenant-a"},
            "sequence": sequence,
            "type": event_type,
            "occurredAt": "2026-08-13T08:00:00Z",
            "payload": payload or {},
        }
    )


class AnalysisPolicyTests(unittest.TestCase):
    def test_user_stop_never_enters_model_analysis(self) -> None:
        decision = classify_run_outcome(
            "run.failed",
            {
                "initiator": "user",
                "completionReason": "user_stopped",
                "message": "用户手动停止",
            },
        )
        self.assertEqual(OutcomeCategory.USER_STOPPED, decision.category)
        self.assertEqual(AnalysisPolicy.SKIP, decision.analysis_policy)

    def test_business_missing_counts_are_visible_but_skipped(self) -> None:
        decision = classify_run_outcome(
            "run.partial",
            {
                "failureDomain": "business",
                "completionReason": "business_data_missing",
                "completedCount": 18,
                "missingCount": 2,
                "totalCount": 20,
            },
        )
        self.assertEqual(OutcomeCategory.BUSINESS_INCOMPLETE, decision.category)
        self.assertEqual(AnalysisPolicy.SKIP, decision.analysis_policy)
        self.assertEqual(18, decision.completed_count)
        self.assertEqual(2, decision.missing_count)

    def test_conflicting_technical_evidence_cannot_be_suppressed_as_business(self) -> None:
        decision = classify_run_outcome(
            "run.failed",
            {
                "failureDomain": "business",
                "completionReason": "business_data_missing",
                "errorCode": "HTTP_503",
            },
        )
        self.assertEqual(OutcomeCategory.TECHNICAL_FAILURE, decision.category)
        self.assertEqual(AnalysisPolicy.AUTOMATIC, decision.analysis_policy)

    def test_unknown_partial_is_automatically_analyzed(self) -> None:
        decision = classify_run_outcome("run.partial", {"message": "Only some rows completed"})
        self.assertEqual(OutcomeCategory.NEEDS_REVIEW, decision.category)
        self.assertEqual(AnalysisPolicy.AUTOMATIC, decision.analysis_policy)

    def test_missing_count_without_business_reason_still_needs_analysis(self) -> None:
        decision = classify_run_outcome(
            "run.partial",
            {"completedCount": 8, "missingCount": 2, "totalCount": 10},
        )
        self.assertEqual(OutcomeCategory.NEEDS_REVIEW, decision.category)
        self.assertEqual(AnalysisPolicy.AUTOMATIC, decision.analysis_policy)
        self.assertEqual(2, decision.missing_count)

    def test_incident_business_metadata_is_a_second_server_side_guard(self) -> None:
        decision = classify_incident_outcome(
            {
                "failureDomain": "business",
                "completionReason": "business_rule_not_met",
                "details": {},
            }
        )
        self.assertEqual(AnalysisPolicy.SKIP, decision.analysis_policy)

    def test_service_skips_automatic_analysis_but_allows_business_follow_up(self) -> None:
        store = MemoryEventStore()
        service = ObserverService(store, RuleAnalyzer(), analyzer_workers=1)
        service.start()
        try:
            service.ingest_event(event("run.started", 0))
            result = service.ingest_event(
                event(
                    "run.partial",
                    1,
                    {
                        "failureDomain": "business",
                        "completionReason": "business_data_missing",
                        "completedCount": 18,
                        "missingCount": 2,
                    },
                )
            )["run"]
            self.assertEqual("business_incomplete", result["outcomeCategory"])
            self.assertEqual("skip", result["analysisPolicy"])
            self.assertEqual([], store.list_analyses("tos", "test", "run-policy-1"))
            with self.assertRaises(RunAnalysisNotAllowed):
                service.analyze_run("tos", "test", "run-policy-1")
            answer = service.answer_run(
                "tos", "test", "run-policy-1", "刚才分析了什么问题？"
            )
            self.assertIsNotNone(answer)
            assert answer is not None
            self.assertEqual("assistant", answer["kind"])
            self.assertEqual("interactive", answer["category"])
            history = store.list_analyses("tos", "test", "run-policy-1")
            self.assertEqual(1, len(history))
            self.assertEqual("assistant", history[0]["kind"])
        finally:
            service.close()


if __name__ == "__main__":
    unittest.main()
