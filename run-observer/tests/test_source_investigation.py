from __future__ import annotations

import sys
import unittest
from dataclasses import replace
from datetime import datetime, timedelta, timezone
from pathlib import Path

from pydantic import ValidationError


ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from fastapi.testclient import TestClient  # noqa: E402

from app.analyzer import _apply_model_analysis  # noqa: E402
from app.config import Settings  # noqa: E402
from app.main import create_app  # noqa: E402
from app.source_investigation.broker import SourceInvestigationBroker  # noqa: E402
from app.source_investigation.contracts import (  # noqa: E402
    SourceAgentRegistration,
    SourceInvestigationCompletion,
    SourceInvestigationCreate,
    SourceInvestigationHeartbeat,
    SourceInvestigationQuery,
    SourceInvestigationReview,
    SourceInvestigationResult,
)
from app.source_investigation.projector import (  # noqa: E402
    AnalysisInvestigationProjector,
    _analysis_ready_for_local_handoff,
)
from app.source_investigation.repository import MemorySourceInvestigationRepository  # noqa: E402
from app.source_investigation.repository import _binding_rows  # noqa: E402
from app.store import MemoryEventStore  # noqa: E402


def registration(agent_id: str = "agent-a", scope_id: str = "tenant-a") -> SourceAgentRegistration:
    return SourceAgentRegistration.model_validate(
        {
            "agentId": agent_id,
            "agentVersion": "1.0.0",
            "bindings": [
                {
                    "sourceSystem": "tos",
                    "environment": "test",
                    "scopeKind": "tenant",
                    "scopeId": scope_id,
                    "workspaces": [{"repoAlias": "tos-main", "modules": ["shipping"]}],
                }
            ],
        }
    )


def ready_analysis(
    analysis_id: str = "analysis-1",
    summary: str = "Timeout while loading the target page",
    **overrides,
) -> dict[str, object]:
    result: dict[str, object] = {
        "analysisId": analysis_id,
        "provider": "http-agent",
        "summary": summary,
        "rootCause": "The navigation adapter did not handle the timeout state.",
        "recommendations": ["Inspect the navigation adapter"],
        "confidence": 0.8,
        "evidenceCoverage": {
            "status": "complete",
            "localProbe": "fulfilled",
            "diagnosticBundleCount": 1,
            "artifactCount": 0,
            "artifactReadyCount": 0,
            "artifactUnavailableCount": 0,
            "missing": [],
        },
        "actionability": {
            "score": 0.82,
            "level": "high",
            "recommendedAction": "local_source_review",
            "codeReviewRecommended": True,
            "rationale": "现有证据表明源码复核有较高价值。",
        },
        "investigationStage": "source_correlation",
        "stopReason": "local_source_review_required",
        "handoffReady": True,
    }
    result.update(overrides)
    return result


def create_request(
    scope_id: str = "tenant-a",
    analysis_id: str = "analysis-1",
    canonical_run_key: str = "a" * 64,
) -> SourceInvestigationCreate:
    return SourceInvestigationCreate.model_validate(
        {
            "sourceSystem": "tos",
            "environment": "test",
            "scopeKind": "tenant",
            "scopeId": scope_id,
            "module": "shipping",
            "subjectRef": {
                "kind": "run",
                "runId": "run-1",
                "canonicalRunKey": canonical_run_key,
                "attemptId": "attempt-1",
                "analysisId": analysis_id,
            },
            "cloudAnalysis": ready_analysis(
                analysis_id,
                evidenceCoverage={
                    "status": "complete",
                    "localProbe": "fulfilled",
                    "diagnosticBundleCount": 1,
                    "artifactCount": 1,
                    "artifactReadyCount": 1,
                    "artifactUnavailableCount": 0,
                    "missing": [],
                },
            ),
            "evidenceFiles": [{
                "fileId": "17",
                "refId": "tos-download-center:file:17",
                "fileName": "shipping-input.xlsx",
                "role": "source_excel",
                "contentType": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                "size": 2048,
                "sha256": "b" * 64,
            }],
            "references": [{"kind": "run", "refId": "run-1"}],
        }
    )


def successful_completion(job: dict[str, object]) -> SourceInvestigationCompletion:
    return SourceInvestigationCompletion.model_validate(
        {
            "agentId": "agent-a",
            "leaseId": job["leaseId"],
            "result": {
                "summary": "The navigation adapter does not handle the timeout state.",
                "confidence": 0.91,
                "proposal": {
                    "summary": "Add a bounded retry proposal for administrator review.",
                    "approvalRequired": True,
                },
                "sourceRefs": [
                    {
                        "repoAlias": "tos-main",
                        "relativePath": "automation/shipping/adapter.py",
                        "startLine": 42,
                        "endLine": 57,
                        "symbol": "open_shipping_page",
                        "contentHash": "a" * 64,
                    }
                ],
            },
        }
    )


def execution_completion(job: dict[str, object]) -> SourceInvestigationCompletion:
    return SourceInvestigationCompletion.model_validate(
        {
            "agentId": "agent-a",
            "leaseId": job["leaseId"],
            "result": {
                "summary": "LuenThai applied the approved timeout guard.",
                "confidence": 0.95,
                "resultMode": "execution",
                "executedByLocalAgent": True,
                "executionStatus": "changed",
                "changeSummary": "Added the approved bounded timeout guard.",
                "verificationSummary": "Targeted tests passed.",
                "verificationPassed": True,
                "proposal": {
                    "summary": "Approved change was applied locally.",
                    "approvalRequired": True,
                },
                "sourceRefs": [
                    {
                        "repoAlias": "tos-main",
                        "relativePath": "automation/shipping/adapter.py",
                        "startLine": 42,
                        "endLine": 57,
                        "symbol": "open_shipping_page",
                        "contentHash": "c" * 64,
                    }
                ],
            },
        }
    )


class SourceInvestigationBrokerTests(unittest.TestCase):
    def setUp(self) -> None:
        self.now = [datetime(2026, 8, 13, tzinfo=timezone.utc)]
        self.repository = MemorySourceInvestigationRepository()
        self.signals: list[dict[str, object]] = []
        self.broker = SourceInvestigationBroker(
            self.repository,
            lease_seconds=15,
            registration_ttl_seconds=600,
            poll_max_wait_seconds=0,
            publish=self.signals.append,
            clock=lambda: self.now[0],
        )

    def test_exact_scope_multi_agent_lease_and_timeout_reassignment(self) -> None:
        self.broker.register(registration("agent-a", "tenant-a"))
        self.broker.register(registration("agent-b", "tenant-b"))
        created = self.broker.create(create_request("tenant-b"))
        self.assertTrue(created["created"])
        self.assertIsNone(self.broker.poll("agent-a", 0)["job"])
        first = self.broker.poll("agent-b", 0)["job"]
        self.assertIsNotNone(first)
        self.assertEqual("tenant-b", first["scopeId"])

        # A second exact-scope agent can pick up the abandoned job after expiry.
        self.broker.register(registration("agent-c", "tenant-b"))
        self.now[0] += timedelta(seconds=16)
        second = self.broker.poll("agent-c", 0)["job"]
        self.assertEqual(first["jobId"], second["jobId"])
        self.assertNotEqual(first["leaseId"], second["leaseId"])
        detail = self.broker.get(first["jobId"])
        self.assertIn("reassigned", [item["type"] for item in detail["events"]])

    def test_registration_normalizes_durable_job_bindings(self) -> None:
        rows = _binding_rows(registration())
        self.assertEqual(
            [("agent-a", "tos", "test", "tenant", "tenant-a", "shipping", "tos-main")],
            rows,
        )

    def test_progress_trace_and_idempotent_completion(self) -> None:
        self.broker.register(registration())
        first_create = self.broker.create(create_request())
        second_create = self.broker.create(create_request())
        self.assertTrue(first_create["created"])
        self.assertFalse(second_create["created"])
        job = self.broker.poll("agent-a", 0)["job"]
        heartbeat = SourceInvestigationHeartbeat.model_validate(
            {
                "agentId": "agent-a",
                "leaseId": job["leaseId"],
                "progress": {
                    "phase": "source-search",
                    "title": "Searching symbols in the mapped repository",
                    "tool": "source.search",
                    "status": "running",
                },
            }
        )
        self.broker.heartbeat(job["jobId"], heartbeat)
        authorized = self.broker.authorize_evidence_file(
            job["jobId"], "agent-a", str(job["leaseId"]), "17"
        )
        self.assertEqual("run-1", authorized["runId"])
        self.assertEqual("shipping-input.xlsx", authorized["file"]["fileName"])
        completion = successful_completion(job)
        first = self.broker.complete(job["jobId"], completion)
        duplicate = self.broker.complete(job["jobId"], completion)
        self.assertFalse(first["duplicate"])
        self.assertTrue(duplicate["duplicate"])
        detail = self.broker.get(job["jobId"])
        event_types = [item["type"] for item in detail["events"]]
        self.assertEqual(["created", "leased", "progress", "completed"], event_types)
        self.assertTrue(detail["job"]["result"]["proposal"]["approvalRequired"])
        self.assertEqual("pending", detail["job"]["reviewStatus"])
        reviewed = self.broker.review(
            job["jobId"],
            SourceInvestigationReview(
                decision="approve_change", actorId="admin-1", actorName="Admin"
            ),
        )
        self.assertEqual("approved_for_change", reviewed["job"]["reviewStatus"])
        self.assertEqual("queued", reviewed["job"]["status"])
        self.assertEqual(
            "approved_change", reviewed["job"]["executionAuthorization"]
        )
        execution_job = self.broker.poll("agent-a", 0)["job"]
        self.assertEqual("approved_change", execution_job["executionAuthorization"])
        executed = self.broker.complete(
            execution_job["jobId"], execution_completion(execution_job)
        )
        self.assertEqual("completed", executed["job"]["status"])
        self.assertEqual("execution", executed["job"]["result"]["resultMode"])
        self.assertTrue(executed["job"]["result"]["verificationPassed"])
        self.assertEqual("review", executed["job"]["reviewResult"]["resultMode"])
        self.assertTrue(executed["job"]["reviewResult"]["proposal"]["approvalRequired"])
        self.assertTrue(any(item["kind"] == "source-investigation.progress" for item in self.signals))
        self.assertTrue(any(item["kind"] == "source-investigation.completed" for item in self.signals))
        listed = self.broker.list(
            SourceInvestigationQuery(
                sourceSystem="tos", environment="test", scopeKind="tenant",
                scopeId="tenant-a", subjectKind="run", runId="run-1",
                canonicalRunKey="a" * 64,
            )
        )
        self.assertEqual(1, listed["total"])

    def test_execution_result_is_rejected_before_user_approval(self) -> None:
        self.broker.register(registration())
        created = self.broker.create(create_request(analysis_id="approval-guard"))
        self.assertTrue(created["created"])
        job = self.broker.poll("agent-a", 0)["job"]
        with self.assertRaisesRegex(Exception, "source_change_not_approved"):
            self.broker.complete(job["jobId"], execution_completion(job))

    def test_canonical_run_filter_isolates_same_raw_run_in_same_scope(self) -> None:
        first = self.broker.create(create_request(analysis_id="analysis-a", canonical_run_key="a" * 64))
        second = self.broker.create(create_request(analysis_id="analysis-b", canonical_run_key="b" * 64))
        self.assertNotEqual(first["job"]["jobId"], second["job"]["jobId"])

        common = {
            "sourceSystem": "tos", "environment": "test", "scopeKind": "tenant",
            "scopeId": "tenant-a", "subjectKind": "run", "runId": "run-1",
        }
        self.assertEqual(2, self.broker.list(SourceInvestigationQuery(**common))["total"])
        isolated = self.broker.list(
            SourceInvestigationQuery(**common, canonicalRunKey="b" * 64)
        )
        self.assertEqual(1, isolated["total"])
        self.assertEqual("b" * 64, isolated["items"][0]["subjectRef"]["canonicalRunKey"])

    def test_contract_rejects_paths_source_bodies_and_registration_local_path(self) -> None:
        unsafe_registration = registration().model_dump(mode="json")
        unsafe_registration["bindings"][0]["workspaces"][0]["localPath"] = "C:/source"
        with self.assertRaises(ValidationError):
            SourceAgentRegistration.model_validate(unsafe_registration)
        unsafe_registration = registration().model_dump(mode="json")
        unsafe_registration["bindings"][0]["workspaces"][0]["modules"] = ["C:/source"]
        with self.assertRaises(ValidationError):
            SourceAgentRegistration.model_validate(unsafe_registration)

        result = {
            "summary": "Found the issue at C:\\secret\\source.py",
            "confidence": 0.8,
            "proposal": {"approvalRequired": True},
            "sourceRefs": [],
        }
        with self.assertRaises(ValidationError):
            SourceInvestigationResult.model_validate(result)
        result["summary"] = "Found the issue in /workspace/tos/source.py"
        with self.assertRaises(ValidationError):
            SourceInvestigationResult.model_validate(result)
        result["summary"] = "```python\nprint('source body')\n```"
        with self.assertRaises(ValidationError):
            SourceInvestigationResult.model_validate(result)

    def test_completion_rejects_unregistered_repository_alias(self) -> None:
        self.broker.register(registration())
        self.broker.create(create_request())
        job = self.broker.poll("agent-a", 0)["job"]
        body = successful_completion(job).model_dump(mode="json")
        body["result"]["sourceRefs"][0]["repoAlias"] = "another-repository"
        with self.assertRaisesRegex(Exception, "source_reference_workspace_mismatch"):
            self.broker.complete(
                job["jobId"], SourceInvestigationCompletion.model_validate(body)
            )


class SourceInvestigationProjectorTests(unittest.TestCase):
    def test_server_diagnostic_handoff_does_not_require_desktop_probe(self) -> None:
        analysis = ready_analysis(
            evidenceCoverage={
                "status": "complete",
                "localProbe": "not_applicable",
                "diagnosticBundleCount": 1,
                "artifactCount": 0,
                "artifactReadyCount": 0,
                "artifactUnavailableCount": 0,
                "missing": [],
            },
        )

        self.assertTrue(_analysis_ready_for_local_handoff(analysis))

    def test_complete_cloud_triage_can_handoff_when_root_cause_needs_source_review(self) -> None:
        baseline = ready_analysis(rootCause="", handoffReady=False)
        baseline.update({"safeToRetry": False, "evidence": ["timeout at navigation"], "suggestions": []})
        projected = _apply_model_analysis(
            baseline,
            {
                "summary": "Cloud evidence is complete; local source correlation is required.",
                "category": "unknown",
                "confidence": 0.45,
                "rootCause": "",
                "evidence": ["timeout at navigation"],
            },
            analysis_id="analysis-source-review",
            provider="http-agent",
        )

        self.assertTrue(projected["handoffReady"])
        self.assertEqual("", projected["rootCause"])
        self.assertTrue(_analysis_ready_for_local_handoff(projected))

    def test_ungrounded_model_result_cannot_open_source_review(self) -> None:
        baseline = ready_analysis(rootCause="", handoffReady=False)
        baseline.update({"safeToRetry": False, "evidence": ["timeout at navigation"], "suggestions": []})
        projected = _apply_model_analysis(
            baseline,
            {
                "summary": "需要检查源码",
                "category": "selector",
                "confidence": 0.95,
                "rootCause": "页面结构变化",
                "evidence": ["invented selector failure"],
            },
            analysis_id="analysis-ungrounded",
            provider="http-agent",
        )

        self.assertFalse(projected["handoffReady"])
        self.assertEqual("analysis_not_grounded", projected["stopReason"])
        self.assertEqual("operator_review", projected["actionability"]["recommendedAction"])

    def test_malformed_actionability_score_is_rejected_without_crashing(self) -> None:
        analysis = ready_analysis()
        analysis["actionability"] = {
            **analysis["actionability"],
            "score": "not-a-number",
        }

        self.assertFalse(_analysis_ready_for_local_handoff(analysis))

    def test_retryable_dependency_failure_stops_before_source_review(self) -> None:
        baseline = ready_analysis(rootCause="", handoffReady=False)
        baseline.update({"safeToRetry": False, "evidence": ["connection refused"], "suggestions": []})
        projected = _apply_model_analysis(
            baseline,
            {
                "summary": "依赖服务暂时不可用",
                "category": "network",
                "confidence": 0.96,
                "rootCause": "上游服务拒绝连接",
                "safeToRetry": True,
                "evidence": ["connection refused"],
            },
            analysis_id="analysis-retry-first",
            provider="http-agent",
        )

        self.assertFalse(projected["handoffReady"])
        self.assertEqual("retry_with_backoff", projected["actionability"]["recommendedAction"])
        self.assertEqual("retryable_external_failure", projected["stopReason"])
        self.assertFalse(_analysis_ready_for_local_handoff(projected))

    def test_run_analysis_projects_once_with_sanitized_cloud_analysis(self) -> None:
        class Hub:
            def subscribe(self):  # pragma: no cover - direct projection test
                raise AssertionError

        class Service:
            hub = Hub()

            requested_key = ""

            def get_run_detail_by_key(self, canonical_run_key):
                self.requested_key = canonical_run_key
                return {
                    "run": {
                        "runId": "run-1", "attemptId": "attempt-1", "moduleId": "shipping",
                        "tenantId": "tenant-a", "ownerUserId": "", "instanceId": "helper-a",
                        "status": "failed", "outcomeCategory": "technical_failure",
                        "analysisPolicy": "automatic",
                        "currentStepName": "Upload invoice", "message": "upload failed",
                        "errorFingerprint": "f" * 64,
                    },
                    "analyses": [
                        ready_analysis(
                            summary="Failure in C:\\private\\source.py token=super-secret",
                            suggestions=["Inspect C:\\private\\adapter.py"],
                            confidence=0.7,
                        )
                    ],
                    "events": [{
                        "eventId": "event-1", "type": "run.failed",
                        "occurredAt": "2026-08-13T02:01:02+00:00",
                        "payload": {
                            "errorType": "UploadError",
                            "message": "request failed at C:\\private\\source.py token=super-secret",
                            "stackSummary": "at UploadService.send (C:\\private\\source.py:42)\nat Worker.run (/srv/app.py:9)",
                        },
                    }],
                    "diagnostics": [{
                        "logs": [{
                            "level": "error",
                            "stepId": "upload",
                            "message": "failed at C:\\private\\source.py token=super-secret",
                        }],
                        "steps": [{
                            "name": "Upload invoice",
                            "status": "failed",
                            "message": "browser rejected the file",
                        }],
                    }],
                }

        broker = SourceInvestigationBroker(MemorySourceInvestigationRepository())
        projector = AnalysisInvestigationProjector(Service(), broker)
        signal = {
            "kind": "analysis.ready", "sourceSystem": "tos", "environment": "test",
            "runId": "run-1", "canonicalRunKey": "c" * 64,
            "analysisId": "analysis-1",
        }
        first = projector.project_signal(signal)
        second = projector.project_signal(signal)
        self.assertTrue(first["created"])
        self.assertFalse(second["created"])
        self.assertEqual("c" * 64, projector._service.requested_key)
        self.assertEqual(
            "c" * 64, first["job"]["subjectRef"]["canonicalRunKey"]
        )
        summary = first["job"]["cloudAnalysis"]["summary"]
        self.assertNotIn("C:\\", summary)
        self.assertNotIn("super-secret", summary)
        evidence = first["job"]["failureEvidence"]
        self.assertEqual("UploadError", evidence["errorType"])
        self.assertEqual("Upload invoice", evidence["failedStep"])
        self.assertEqual(["UploadService.send", "Worker.run"], evidence["normalizedStackSymbols"])
        self.assertNotIn("C:\\", evidence["message"])
        self.assertNotIn("super-secret", evidence["message"])
        self.assertTrue(evidence["diagnosticEvidence"])
        joined_diagnostics = " ".join(evidence["diagnosticEvidence"])
        self.assertNotIn("C:\\", joined_diagnostics)
        self.assertNotIn("super-secret", joined_diagnostics)

    def test_failure_evidence_rejects_paths_storage_and_source_bodies(self) -> None:
        body = create_request().model_dump(mode="json")
        body["failureEvidence"] = {
            "message": "download failed from s3://private-bucket/object",
            "normalizedStackSymbols": ["valid.symbol", "C:\\private\\source.py"],
        }

        request = SourceInvestigationCreate.model_validate(body)

        self.assertNotIn("s3://", request.failureEvidence.message)
        self.assertEqual(["valid.symbol"], request.failureEvidence.normalizedStackSymbols)

    def test_trusted_run_backfill_uses_latest_non_interactive_analysis(self) -> None:
        class Hub:
            def subscribe(self):  # pragma: no cover - direct projection test
                raise AssertionError

        class Service:
            hub = Hub()

            def get_run_detail_by_key(self, canonical_run_key):
                return {
                    "run": {
                        "sourceSystem": "tos",
                        "environment": "test",
                        "runId": "run-1",
                        "attemptId": "attempt-1",
                        "moduleId": "shipping",
                        "tenantId": "tenant-a",
                        "canonicalRunKey": canonical_run_key,
                        "status": "failed",
                        "outcomeCategory": "technical_failure",
                        "analysisPolicy": "automatic",
                    },
                    "analyses": [
                        ready_analysis(summary="root cause"),
                        {
                            "analysisId": "answer-1",
                            "summary": "interactive answer",
                            "category": "interactive",
                        },
                    ],
                    "events": [],
                }

        projector = AnalysisInvestigationProjector(
            Service(),
            SourceInvestigationBroker(MemorySourceInvestigationRepository()),
        )
        result = projector.create_for_run("d" * 64)

        self.assertIsNotNone(result)
        self.assertEqual("analysis-1", result["job"]["cloudAnalysis"]["analysisId"])

    def test_reconcile_persisted_analyses_recovers_lost_signals_idempotently(self) -> None:
        class Hub:
            def subscribe(self):  # pragma: no cover - direct reconciliation test
                raise AssertionError

        class Store:
            def list_recent_analyses(self, limit):
                self.run_limit = limit
                return [
                    {
                        "analysisId": "analysis-1",
                        "sourceSystem": "tos",
                        "environment": "test",
                        "runId": "run-1",
                        "canonicalRunKey": "e" * 64,
                    },
                    {
                        "analysisId": "answer-1",
                        "sourceSystem": "tos",
                        "environment": "test",
                        "runId": "run-1",
                        "canonicalRunKey": "e" * 64,
                        "kind": "assistant",
                    },
                ]

            def list_recent_incident_analyses(self, limit):
                self.incident_limit = limit
                return []

        class Service:
            hub = Hub()
            store = Store()

            def get_run_detail_by_key(self, canonical_run_key):
                return {
                    "run": {
                        "sourceSystem": "tos",
                        "environment": "test",
                        "runId": "run-1",
                        "attemptId": "attempt-1",
                        "moduleId": "shipping",
                        "tenantId": "tenant-a",
                        "canonicalRunKey": canonical_run_key,
                        "status": "failed",
                        "outcomeCategory": "technical_failure",
                        "analysisPolicy": "automatic",
                    },
                    "analyses": [
                        ready_analysis(summary="root cause"),
                        {
                            "analysisId": "answer-1",
                            "summary": "interactive answer",
                            "kind": "assistant",
                        },
                    ],
                    "events": [],
                }

        broker = SourceInvestigationBroker(MemorySourceInvestigationRepository())
        projector = AnalysisInvestigationProjector(
            Service(), broker, reconcile_batch_size=37
        )

        first = projector.reconcile_persisted_analyses()
        second = projector.reconcile_persisted_analyses()

        self.assertEqual(
            {"scanned": 1, "created": 1, "skipped": 1, "failed": 0}, first
        )
        self.assertEqual(
            {"scanned": 1, "created": 0, "skipped": 1, "failed": 0}, second
        )
        self.assertEqual(37, projector._service.store.run_limit)
        self.assertEqual(1, broker.list(SourceInvestigationQuery())["total"])

    def test_reconcile_persisted_incident_analysis_is_not_dispatched_locally(self) -> None:
        class Hub:
            def subscribe(self):  # pragma: no cover - direct reconciliation test
                raise AssertionError

        class Store:
            def list_recent_analyses(self, limit):
                return []

            def list_recent_incident_analyses(self, limit):
                return [{
                    "analysisId": "incident-analysis-1",
                    "sourceSystem": "tos",
                    "environment": "test",
                    "scopeKind": "tenant",
                    "scopeId": "tenant-a",
                    "fingerprint": "f" * 64,
                }]

        class Service:
            hub = Hub()
            store = Store()

            def get_incident_detail(
                self, source_system, environment, scope_kind, scope_id, fingerprint
            ):
                return {
                    "incident": {
                        "sourceSystem": source_system,
                        "environment": environment,
                        "scopeKind": scope_kind,
                        "scopeId": scope_id,
                        "fingerprint": fingerprint,
                        "component": "identity",
                        "kind": "renderer.http_error",
                    },
                    "analyses": [{
                        "analysisId": "incident-analysis-1",
                        "summary": "profile API unavailable",
                    }],
                    "occurrences": [],
                }

        broker = SourceInvestigationBroker(MemorySourceInvestigationRepository())
        stats = AnalysisInvestigationProjector(
            Service(), broker
        ).reconcile_persisted_analyses()

        self.assertEqual(
            {"scanned": 0, "created": 0, "skipped": 1, "failed": 0}, stats
        )
        self.assertEqual(0, broker.list(SourceInvestigationQuery())["total"])


class SourceInvestigationApiTests(unittest.TestCase):
    def test_agent_channel_is_disabled_without_dedicated_token(self) -> None:
        settings = replace(
            Settings.from_env(),
            ingest_token="ingest-token",
            internal_token="internal-token",
            source_agent_token="",
        )
        with TestClient(create_app(settings=settings, store=MemoryEventStore())) as client:
            response = client.post("/v1/source-agents/register", json=registration().model_dump(mode="json"))
            self.assertEqual(503, response.status_code)

    def test_agent_and_internal_routes_use_distinct_tokens(self) -> None:
        settings = replace(
            Settings.from_env(),
            ingest_token="ingest-token",
            internal_token="internal-token",
            source_agent_token="source-agent-token",
            ingest_source_system="tos",
        )
        with TestClient(create_app(settings=settings, store=MemoryEventStore())) as client:
            body = registration().model_dump(mode="json")
            self.assertEqual(401, client.post("/v1/source-agents/register", json=body).status_code)
            registered = client.post(
                "/v1/source-agents/register",
                headers={"Authorization": "Bearer source-agent-token"},
                json=body,
            )
            self.assertEqual(200, registered.status_code, registered.text)
            self.assertEqual(
                401,
                client.get(
                    "/internal/v1/source-investigations",
                    headers={"Authorization": "Bearer source-agent-token"},
                ).status_code,
            )
            self.assertEqual(
                200,
                client.get(
                    "/internal/v1/source-investigations",
                    headers={"Authorization": "Bearer internal-token"},
                ).status_code,
            )
            run_list = client.get(
                "/internal/v1/source-investigations",
                headers={"Authorization": "Bearer internal-token"},
                params={"subjectKind": "run"},
            )
            self.assertEqual(200, run_list.status_code, run_list.text)

    def test_internal_projection_waits_for_complete_cloud_evidence(self) -> None:
        settings = replace(
            Settings.from_env(),
            ingest_token="ingest-token",
            internal_token="internal-token",
            source_agent_token="source-agent-token",
        )
        store = MemoryEventStore()
        with TestClient(create_app(settings=settings, store=store)) as client:
            event = {
                "schemaVersion": "1.0",
                "eventId": "event-1",
                "source": {
                    "system": "tos",
                    "instanceId": "helper-a",
                    "environment": "test",
                    "version": "1.0.0",
                },
                "run": {
                    "runId": "run-1",
                    "moduleId": "shipping",
                    "attemptId": "attempt-1",
                    "batchId": "",
                    "parentRunId": "",
                    "trigger": "manual",
                },
                "scope": {"tenantId": "tenant-a"},
                "sequence": 1,
                "type": "run.failed",
                "occurredAt": "2026-08-13T02:00:00Z",
                "payload": {"message": "upload failed"},
                "extensions": {},
            }
            ingested = client.post(
                "/v1/events:batch",
                headers={"Authorization": "Bearer ingest-token"},
                json={"events": [event]},
            )
            self.assertEqual(200, ingested.status_code, ingested.text)
            run = client.get(
                "/internal/v1/runs/tos/test/run-1",
                headers={"Authorization": "Bearer internal-token"},
            ).json()["run"]
            analysis = client.post(
                f"/internal/v1/runs/by-key/{run['canonicalRunKey']}/analysis:retry",
                headers={"Authorization": "Bearer internal-token"},
                json={},
            )
            self.assertEqual(200, analysis.status_code, analysis.text)

            projected = client.post(
                "/internal/v1/source-investigations:project-run",
                headers={"Authorization": "Bearer internal-token"},
                params={"canonicalRunKey": run["canonicalRunKey"]},
                json={},
            )

            self.assertEqual(404, projected.status_code, projected.text)
            self.assertEqual("Run analysis not found", projected.json()["detail"])


if __name__ == "__main__":
    unittest.main()
