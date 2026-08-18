from __future__ import annotations

import os
import sys
import unittest
import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timezone
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from app.analyzer import RuleAnalyzer  # noqa: E402
from app.contracts import BusinessFollowUpUpdate, DiagnosticBundle, EventBatch, RunEvent, RunQuery  # noqa: E402
from app.projection import InvalidStateTransition  # noqa: E402
from app.service import (  # noqa: E402
    BusinessFollowUpNotAllowed,
    ObserverService,
    _event_evidence,
)
from app.store import DuplicateBodyConflict, MemoryEventStore  # noqa: E402
from app.knowledge.contracts import (  # noqa: E402
    KnowledgeListQuery,
    KnowledgeScope,
    ReviewAction,
    RevisionAction,
    VerificationAction,
)
from app.knowledge.repository import MemoryKnowledgeRepository  # noqa: E402
from app.knowledge.service import KnowledgeService  # noqa: E402


def event(
    event_type: str,
    sequence: int,
    *,
    event_id: str | None = None,
    run_id: str = "run-1",
    attempt_id: str = "attempt-1",
    occurred_at: str = "2026-08-12T16:00:00Z",
    payload: dict | None = None,
) -> RunEvent:
    return RunEvent.model_validate(
        {
            "schemaVersion": "1.0",
            "eventId": event_id or str(uuid.uuid4()),
            "source": {
                "system": "example-system",
                "instanceId": "helper-a",
                "environment": "test",
                "version": "1.0.0",
            },
            "run": {
                "runId": run_id,
                "moduleId": "sample-module",
                "attemptId": attempt_id,
                "batchId": "",
                "parentRunId": "",
                "trigger": "manual",
            },
            "scope": {
                "tenantId": "tenant-a",
                "organizationId": "org-a",
                "ownerUserId": "user-a",
                "ownerName": "Alice",
            },
            "sequence": sequence,
            "type": event_type,
            "occurredAt": occurred_at,
            "payload": payload or {},
            "extensions": {},
        }
    )


class ObserverServiceTests(unittest.TestCase):
    def test_agent_event_projection_only_keeps_execution_location_extension(self) -> None:
        projected = _event_evidence(
            {
                "eventId": "event-1",
                "sequence": 1,
                "type": "run.failed",
                "occurredAt": "2026-08-14T09:00:00Z",
                "extensions": {
                    "executionLocation": "SERVER",
                    "privateProducerField": "must-not-reach-agent",
                },
                "payload": {"message": "controlled failure"},
            }
        )

        self.assertEqual({"executionLocation": "server"}, projected["extensions"])
        self.assertNotIn("privateProducerField", str(projected))

    def setUp(self) -> None:
        self.store = MemoryEventStore()
        self.service = ObserverService(self.store, RuleAnalyzer(), analyzer_workers=2)
        self.service.start()

    def tearDown(self) -> None:
        self.service.close()

    def test_event_is_idempotent_and_conflicting_body_is_rejected(self) -> None:
        event_id = str(uuid.uuid4())
        first = event("run.started", 0, event_id=event_id)
        self.assertFalse(self.service.ingest_event(first)["duplicate"])
        self.assertTrue(self.service.ingest_event(first)["duplicate"])

        different = event("run.started", 0, event_id=event_id, payload={"message": "different"})
        with self.assertRaises(DuplicateBodyConflict):
            self.service.ingest_event(different)

    def test_terminal_state_cannot_change_without_resume(self) -> None:
        self.service.ingest_event(event("run.started", 0))
        self.service.ingest_event(event("run.failed", 3, payload={"message": "timeout"}))
        with self.assertRaises(InvalidStateTransition):
            self.service.ingest_event(event("run.succeeded", 4))

        resumed = self.service.ingest_event(event("run.resumed", 5, attempt_id="attempt-2"))["run"]
        self.assertEqual("running", resumed["status"])
        self.assertEqual("attempt-2", resumed["attemptId"])

    def test_many_helpers_and_runs_can_ingest_concurrently(self) -> None:
        events = []
        for user in range(20):
            run_id = f"run-{user}"
            events.append(event("run.started", 0, run_id=run_id))
            for sequence in range(1, 11):
                events.append(
                    event(
                        "run.progress",
                        sequence,
                        run_id=run_id,
                        payload={"percent": sequence * 9},
                    )
                )
        with ThreadPoolExecutor(max_workers=24) as executor:
            list(executor.map(self.service.ingest_event, events))

        page = self.service.list_runs(RunQuery(page=1, pageSize=100))
        self.assertEqual(20, page["total"])
        self.assertTrue(all(item["sequence"] == 10 for item in page["items"]))

    def test_business_issue_has_durable_management_state_and_audit_history(self) -> None:
        self.service.ingest_event(event("run.started", 0))
        snapshot = self.service.ingest_event(
            event(
                "run.partial",
                1,
                payload={
                    "failureDomain": "business",
                    "completionReason": "business_data_missing",
                    "completedCount": 18,
                    "missingCount": 2,
                    "totalCount": 20,
                },
            )
        )["run"]
        key = snapshot["canonicalRunKey"]
        self.assertEqual("pending", snapshot["businessStatus"])
        page = self.service.list_runs(
            RunQuery(outcomeCategory="business_incomplete", businessStatus="pending")
        )
        self.assertEqual(1, page["total"])

        updated = self.service.update_business_follow_up(
            key,
            BusinessFollowUpUpdate(
                status="acknowledged",
                actorId="admin-1",
                actorName="Admin",
                note="Will discuss with operations",
            ),
        )
        self.assertEqual("acknowledged", updated["businessStatus"])
        self.assertEqual("Admin", updated["businessReviewedByName"])
        detail = self.service.get_run_detail_by_key(key)
        self.assertEqual(1, len(detail["businessFollowUpEvents"]))
        self.assertEqual("acknowledged", detail["businessFollowUpEvents"][0]["toStatus"])

        projected_again = {
            field: value
            for field, value in snapshot.items()
            if not field.startswith("business")
        }
        projected_again["sequence"] = 2
        self.store.save_run(projected_again)
        self.assertEqual("acknowledged", self.store.get_run_by_key(key)["businessStatus"])

        with self.assertRaises(BusinessFollowUpNotAllowed):
            self.service.update_business_follow_up(
                key,
                BusinessFollowUpUpdate(status="acknowledged"),
            )

    def test_diagnostic_bundle_is_redacted_and_reanalyzed(self) -> None:
        self.service.ingest_event(event("run.started", 0))
        self.service.ingest_event(event("run.failed", 1, payload={"message": "selector not found"}))
        bundle = DiagnosticBundle.model_validate(
            {
                "schemaVersion": "1.0",
                "bundleId": str(uuid.uuid4()),
                "source": {"system": "example-system", "instanceId": "helper-a", "environment": "test"},
                "run": {"runId": "run-1", "moduleId": "sample-module", "attemptId": "attempt-1"},
                "capturedAt": "2026-08-12T16:01:00Z",
                "trigger": "failed",
                "steps": [{"stepId": "open", "name": "Open page", "status": "failed", "message": "not found"}],
                "logs": [{"message": "Authorization: Bearer abcdefghijklmnop"}],
                "artifacts": [],
                "error": {"password": "plain-text", "message": "selector not found"},
                "context": {},
                "truncated": False,
            }
        )
        self.service.ingest_diagnostic_bundle(bundle)
        stored = self.store.list_diagnostic_bundles("example-system", "test", "run-1")[0]
        self.assertEqual("[redacted]", stored["error"]["password"])
        self.assertNotIn("abcdefghijklmnop", stored["logs"][0]["message"])

    def test_daily_summary_uses_half_open_beijing_day(self) -> None:
        self.service.ingest_event(event("run.started", 0, run_id="inside", occurred_at="2026-08-12T16:00:00Z"))
        self.service.ingest_event(event("run.succeeded", 1, run_id="inside", occurred_at="2026-08-12T16:02:00Z"))
        self.service.ingest_event(event("run.started", 0, run_id="next", occurred_at="2026-08-13T16:00:00Z"))
        summary = self.service.build_daily_summary(date(2026, 8, 13), force=True)
        self.assertEqual(1, summary["metrics"]["total"])
        self.assertEqual(100.0, summary["metrics"]["successRate"])
        self.assertEqual("2.0", summary["schemaVersion"])
        self.assertEqual(1, summary["activity"]["runs"]["total"])
        self.assertEqual(1, summary["activity"]["runs"]["hourly"][0]["total"])
        self.assertEqual(0, summary["activity"]["runs"]["hourly"][23]["total"])
        self.assertEqual(0, summary["activity"]["incidents"]["total"])
        self.assertEqual(24, len(summary["activity"]["incidents"]["hourly"]))

    def test_artifact_rejects_internal_storage_fields(self) -> None:
        with self.assertRaises(ValueError):
            event("run.artifact", 1, payload={"bucket": "private", "objectKey": "secret"})

    def test_artifact_rejects_nested_internal_storage_fields(self) -> None:
        for payload in (
            {"artifact": {"bucket": "private"}},
            {"artifacts": [{"object_key": "secret"}]},
            {"metadata": {"links": [{"signedUrl": "https://private.example/file"}]}},
            {"metadata": {"presigned_url": "https://private.example/file"}},
        ):
            with self.subTest(payload=payload), self.assertRaises(ValueError):
                event("run.artifact", 1, payload=payload)

    def test_grounded_assistant_answer_is_persisted_in_run_history(self) -> None:
        self.service.ingest_event(event("run.started", 0))
        self.service.ingest_event(
            event("run.failed", 1, payload={"stepName": "download", "message": "selector not found"})
        )

        answer = self.service.answer_run(
            "example-system", "test", "run-1", "为什么下载步骤失败？"
        )

        self.assertIsNotNone(answer)
        assert answer is not None
        self.assertEqual("assistant", answer["kind"])
        self.assertEqual("interactive", answer["category"])
        self.assertEqual("为什么下载步骤失败？", answer["question"])
        history = self.store.list_analyses("example-system", "test", "run-1")
        self.assertTrue(any(item.get("kind") == "assistant" for item in history))

    def test_failed_run_analysis_automatically_creates_one_scoped_candidate(self) -> None:
        store = MemoryEventStore()
        knowledge = KnowledgeService(MemoryKnowledgeRepository())
        service = ObserverService(
            store,
            RuleAnalyzer(),
            analyzer_workers=2,
            knowledge_candidate_sink=knowledge,
        )
        service.start()
        try:
            service.ingest_event(event("run.started", 0, run_id="memory-run"))
            service.ingest_event(
                event(
                    "run.failed",
                    1,
                    run_id="memory-run",
                    payload={"message": "selector not found"},
                )
            )
            service.analyze_run("example-system", "test", "memory-run")
            service.analyze_run("example-system", "test", "memory-run")
            listed = knowledge.list_items(
                KnowledgeListQuery(
                    scope=KnowledgeScope(
                        sourceSystem="example-system",
                        environment="test",
                        scopeKind="tenant",
                        scopeId="tenant-a",
                    ),
                    page=1,
                    pageSize=20,
                )
            )
            self.assertEqual(1, listed["total"])
            self.assertEqual("candidate", listed["items"][0]["status"])
            self.assertEqual("pending", listed["items"][0]["verificationStatus"])
            self.assertEqual("1.0.0", listed["items"][0]["sourceVersion"])
        finally:
            service.close()

    def test_verified_knowledge_is_cited_by_later_analysis_and_assistant(self) -> None:
        store = MemoryEventStore()
        knowledge = KnowledgeService(MemoryKnowledgeRepository())
        service = ObserverService(
            store,
            RuleAnalyzer(),
            analyzer_workers=2,
            knowledge_candidate_sink=knowledge,
        )
        service.start()
        try:
            service.ingest_event(event("run.started", 0, run_id="knowledge-first"))
            service.ingest_event(
                event(
                    "run.failed",
                    1,
                    run_id="knowledge-first",
                    payload={"message": "selector not found"},
                )
            )
            service.analyze_run("example-system", "test", "knowledge-first")
            memory_scope = KnowledgeScope(
                sourceSystem="example-system",
                environment="test",
                scopeKind="tenant",
                scopeId="tenant-a",
            )
            item = knowledge.list_items(
                KnowledgeListQuery(scope=memory_scope, page=1, pageSize=20)
            )["items"][0]
            reviewed = knowledge.review(
                memory_scope,
                item["itemId"],
                ReviewAction(
                    expectedRevision=1,
                    actor="admin-1",
                    reason="Reviewed against the failed run evidence.",
                    decision="approve",
                ),
            )
            verified = knowledge.verify(
                memory_scope,
                item["itemId"],
                VerificationAction.model_validate(
                    {
                        "expectedRevision": reviewed["revision"],
                        "actor": "admin-1",
                        "reason": "Controlled retry passed.",
                        "result": "passed",
                        "evidence": [
                            {
                                "evidenceType": "verification",
                                "referenceId": "verified-run-1",
                                "contentSha256": "c" * 64,
                                "claim": "The controlled retry passed after the remediation.",
                            }
                        ],
                    }
                ),
            )
            active = knowledge.promote(
                memory_scope,
                item["itemId"],
                RevisionAction(
                    expectedRevision=verified["revision"],
                    actor="admin-1",
                    reason="Approved verified knowledge for retrieval.",
                ),
            )

            service.ingest_event(event("run.started", 0, run_id="knowledge-later"))
            service.ingest_event(
                event(
                    "run.failed",
                    1,
                    run_id="knowledge-later",
                    payload={"message": "selector not found"},
                )
            )
            later = service.analyze_run("example-system", "test", "knowledge-later")
            assert later is not None
            self.assertEqual(
                active["itemId"], later["knowledgeReferences"][0]["knowledgeId"]
            )
            answer = service.answer_run(
                "example-system", "test", "knowledge-later", "Is this a known failure?"
            )
            assert answer is not None
            self.assertEqual(
                active["itemId"], answer["knowledgeReferences"][0]["knowledgeId"]
            )
        finally:
            service.close()

    def test_tenant_scoped_sse_signals_keep_tenant_on_analysis_and_diagnostic(self) -> None:
        self.service.ingest_event(event("run.started", 0))
        self.service.ingest_event(
            event("run.failed", 1, payload={"message": "selector not found"})
        )
        subscriber = self.service.hub.subscribe()
        try:
            self.service.analyze_run("example-system", "test", "run-1")
            analysis_signal = subscriber.get(timeout=2)
            self.assertEqual("analysis.ready", analysis_signal["kind"])
            self.assertEqual("tenant-a", analysis_signal["tenantId"])

            bundle = DiagnosticBundle.model_validate(
                {
                    "bundleId": str(uuid.uuid4()),
                    "source": {
                        "system": "example-system",
                        "instanceId": "helper-a",
                        "environment": "test",
                    },
                    "run": {
                        "runId": "run-1",
                        "moduleId": "sample-module",
                        "attemptId": "attempt-1",
                    },
                    "capturedAt": "2026-08-12T16:01:00Z",
                    "trigger": "failed",
                }
            )
            self.service.ingest_diagnostic_bundle(bundle)
            diagnostic_signal = subscriber.get(timeout=2)
            while diagnostic_signal.get("kind") != "diagnostic.received":
                diagnostic_signal = subscriber.get(timeout=2)
            self.assertEqual("diagnostic.received", diagnostic_signal["kind"])
            self.assertEqual("tenant-a", diagnostic_signal["tenantId"])
        finally:
            self.service.hub.unsubscribe(subscriber)


if __name__ == "__main__":
    unittest.main()
