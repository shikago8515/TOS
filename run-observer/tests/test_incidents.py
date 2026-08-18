from __future__ import annotations

import sys
import threading
import time
import unittest
import uuid
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from datetime import date
from pathlib import Path

from fastapi.testclient import TestClient


ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from app.analyzer import RuleAnalyzer  # noqa: E402
from app.config import Settings  # noqa: E402
from app.incident_contracts import Incident, IncidentBatch, IncidentQuery  # noqa: E402
from app.main import create_app  # noqa: E402
from app.service import IncidentRateLimitExceeded, ObserverService  # noqa: E402
from app.store import DuplicateBodyConflict, MemoryEventStore, _incident_query_sql  # noqa: E402


def incident(
    *,
    incident_id: str | None = None,
    occurred_at: str = "2026-08-13T01:00:00Z",
    fingerprint: str = "a" * 64,
    severity: str = "error",
    message: str = "renderer TypeError while loading profile",
    details: dict | None = None,
    tenant_id: str = "tenant-a",
    owner_user_id: str = "user-a",
    instance_id: str = "helper-a",
) -> Incident:
    return Incident.model_validate(
        {
            "schemaVersion": "1.0",
            "incidentId": incident_id or str(uuid.uuid4()),
            "source": {
                "system": "example-system",
                "instanceId": instance_id,
                "environment": "test",
                "version": "1.2.3",
            },
            "scope": {"tenantId": tenant_id, "ownerUserId": owner_user_id},
            "type": "renderer.process_gone",
            "severity": severity,
            "occurredAt": occurred_at,
            "summary": message,
            "fingerprint": fingerprint,
            "details": details or {"name": "TypeError", "stack": "at ProfileView:42"},
        }
    )


class _CountingIncidentAnalyzer:
    name = "counting-incident"

    def __init__(self) -> None:
        self.calls = 0
        self.lock = threading.Lock()

    def analyze_incident(self, snapshot, occurrences):
        with self.lock:
            self.calls += 1
        return {
            "analysisId": str(uuid.uuid4()),
            "sourceSystem": snapshot["sourceSystem"],
            "environment": snapshot["environment"],
            "fingerprint": snapshot["fingerprint"],
            "provider": self.name,
            "severity": snapshot["severity"],
            "category": "frontend",
            "confidence": 0.8,
            "summary": "renderer failure",
            "suggestions": ["inspect first application frame"],
            "evidence": [str(occurrences[-1].get("message") or "")],
            "createdAt": "2026-08-13T01:00:00+00:00",
        }

    def answer_incident(self, question, snapshot, occurrences, analyses):
        return {
            "answerId": str(uuid.uuid4()),
            "sourceSystem": snapshot["sourceSystem"],
            "environment": snapshot["environment"],
            "fingerprint": snapshot["fingerprint"],
            "provider": self.name,
            "answer": "The supplied evidence shows a renderer TypeError.",
            "evidence": [str(occurrences[-1].get("message") or "")],
            "createdAt": "2026-08-13T01:00:00+00:00",
        }


class IncidentContractTests(unittest.TestCase):
    def test_electron_aliases_and_defaults_are_supported(self) -> None:
        value = incident(fingerprint="")
        self.assertEqual("renderer.process_gone", value.kind)
        self.assertEqual("renderer", value.component)
        self.assertEqual("renderer TypeError while loading profile", value.message)
        self.assertEqual("at ProfileView:42", value.stack_summary)
        self.assertEqual(64, len(value.fingerprint))

    def test_request_values_secrets_and_storage_locators_are_rejected(self) -> None:
        base = incident().model_dump(mode="json", by_alias=True)
        for mutate in (
            lambda body: body.update({"requestContext": {"method": "GET", "path": "/api/user?token=x"}}),
            lambda body: body.update({"details": {"token": "secret"}}),
            lambda body: body.update({"details": {"extra": {"objectKey": "private/path"}}}),
            lambda body: body.update({"details": {"headers": {"Accept": "json"}}}),
        ):
            body = dict(base)
            mutate(body)
            with self.subTest(body=body), self.assertRaises(ValueError):
                Incident.model_validate(body)


class IncidentServiceTests(unittest.TestCase):
    def setUp(self) -> None:
        self.store = MemoryEventStore()
        self.analyzer = _CountingIncidentAnalyzer()
        self.service = ObserverService(
            self.store,
            RuleAnalyzer(),
            incident_analyzer=self.analyzer,
            incident_analysis_cooldown_seconds=3600,
            analyzer_workers=4,
        )
        self.service.start()

    def tearDown(self) -> None:
        self.service.close()

    def test_idempotency_conflict_and_fingerprint_aggregation(self) -> None:
        event_id = str(uuid.uuid4())
        first = incident(incident_id=event_id, occurred_at="2026-08-13T01:01:00Z")
        self.assertFalse(self.service.ingest_incident(first)["duplicate"])
        self.assertTrue(self.service.ingest_incident(first)["duplicate"])
        with self.assertRaises(DuplicateBodyConflict):
            self.service.ingest_incident(
                incident(incident_id=event_id, message="different content")
            )

        events = [
            incident(occurred_at=f"2026-08-13T01:{minute:02d}:00Z")
            for minute in range(2, 22)
        ]
        with ThreadPoolExecutor(max_workers=12) as executor:
            list(executor.map(self.service.ingest_incident, events))
        snapshot = self.store.get_incident(
            "example-system", "test", "tenant", "tenant-a", "a" * 64
        )
        assert snapshot is not None
        self.assertEqual(21, snapshot["occurrenceCount"])
        self.assertEqual("2026-08-13T01:01:00+00:00", snapshot["firstSeenAt"].isoformat())
        self.assertEqual("2026-08-13T01:21:00+00:00", snapshot["lastSeenAt"].isoformat())

    def test_daily_summary_includes_hourly_incident_groups(self) -> None:
        self.service.ingest_incident(
            incident(incident_id="inside-one", occurred_at="2026-08-13T01:15:00Z")
        )
        self.service.ingest_incident(
            incident(
                incident_id="inside-two",
                occurred_at="2026-08-13T01:45:00Z",
                fingerprint="b" * 64,
            )
        )
        self.service.ingest_incident(
            incident(
                incident_id="next-day",
                occurred_at="2026-08-13T16:00:00Z",
                fingerprint="c" * 64,
            )
        )

        summary = self.service.build_daily_summary(date(2026, 8, 13), force=True)

        self.assertEqual(2, summary["activity"]["incidents"]["total"])
        self.assertEqual(2, summary["activity"]["incidents"]["hourly"][9]["total"])
        self.assertEqual(0, summary["activity"]["incidents"]["hourly"][8]["total"])

    def test_same_fingerprint_isolated_by_tenant_and_empty_tenant_fallback(self) -> None:
        self.service.ingest_incident(
            incident(incident_id="tenant-a-event", tenant_id="tenant-a")
        )
        self.service.ingest_incident(
            incident(incident_id="tenant-b-event", tenant_id="tenant-b")
        )
        tenant_a = self.store.get_incident(
            "example-system", "test", "tenant", "tenant-a", "a" * 64
        )
        tenant_b = self.store.get_incident(
            "example-system", "test", "tenant", "tenant-b", "a" * 64
        )
        assert tenant_a is not None and tenant_b is not None
        self.assertEqual(1, tenant_a["occurrenceCount"])
        self.assertEqual(1, tenant_b["occurrenceCount"])

        self.service.ingest_incident(
            incident(
                incident_id="owner-a-event",
                tenant_id="",
                owner_user_id="owner-a",
                instance_id="helper-a",
            )
        )
        self.service.ingest_incident(
            incident(
                incident_id="instance-b-event",
                tenant_id="",
                owner_user_id="",
                instance_id="helper-b",
            )
        )
        owner = self.store.get_incident(
            "example-system", "test", "owner", "owner-a", "a" * 64
        )
        instance = self.store.get_incident(
            "example-system", "test", "instance", "helper-b", "a" * 64
        )
        assert owner is not None and instance is not None
        self.assertEqual(1, owner["occurrenceCount"])
        self.assertEqual(1, instance["occurrenceCount"])

    def test_detail_analysis_and_assistant_cannot_cross_scope(self) -> None:
        self.service.ingest_incident(
            incident(incident_id="isolated-a", tenant_id="tenant-a", message="tenant A")
        )
        self.service.ingest_incident(
            incident(incident_id="isolated-b", tenant_id="tenant-b", message="tenant B")
        )
        detail = self.service.get_incident_detail(
            "example-system", "test", "tenant", "tenant-a", "a" * 64
        )
        assert detail is not None
        self.assertEqual(["tenant A"], [item["message"] for item in detail["occurrences"]])
        self.assertIsNone(
            self.service.get_incident_detail(
                "example-system", "test", "tenant", "forged", "a" * 64
            )
        )
        analysis = self.service.analyze_incident(
            "example-system", "test", "tenant", "tenant-a", "a" * 64
        )
        assert analysis is not None
        self.assertEqual("tenant-a", analysis["scopeId"])
        answer = self.service.answer_incident(
            "example-system",
            "test",
            "tenant",
            "tenant-a",
            "a" * 64,
            "What failed?",
        )
        assert answer is not None
        self.assertEqual("tenant-a", answer["scopeId"])
        tenant_b_analyses = self.store.list_incident_analyses(
            "example-system", "test", "tenant", "tenant-b", "a" * 64
        )
        self.assertTrue(
            all(item["scopeId"] == "tenant-b" for item in tenant_b_analyses)
        )
        self.assertNotIn(
            analysis["analysisId"],
            {item["analysisId"] for item in tenant_b_analyses},
        )

    def test_cooldown_prevents_one_agent_call_per_occurrence_without_registered_helper(self) -> None:
        for index in range(12):
            self.service.ingest_incident(
                incident(
                    incident_id=f"incident-{index}",
                    occurred_at=f"2026-08-13T02:{index:02d}:00Z",
                )
            )
        deadline = time.monotonic() + 2
        while time.monotonic() < deadline and not self.store.list_incident_analyses(
            "example-system", "test", "tenant", "tenant-a", "a" * 64
        ):
            time.sleep(0.01)
        self.assertEqual(1, self.analyzer.calls)
        tasks = [
            item
            for item in self.service.agent_runtime.store.list_tasks()
            if (item.get("payload") or {}).get("metadata", {}).get("fingerprint") == "a" * 64
        ]
        self.assertEqual(1, len(tasks))
        audit_events = self.service.agent_runtime.store.list_events(tasks[0]["task_id"])
        self.assertFalse(any(item["event_type"].startswith("tool.") for item in audit_events))

    def test_list_detail_and_manual_reanalysis(self) -> None:
        self.service.ingest_incident(incident())
        listed = self.service.list_incidents(
            IncidentQuery(page=1, pageSize=20, severity="error", component="renderer")
        )
        self.assertEqual(1, listed["total"])
        self.assertEqual("open", listed["items"][0]["status"])
        self.assertEqual(
            1,
            self.service.list_incidents(IncidentQuery(status="open"))["total"],
        )
        self.assertEqual(
            0,
            self.service.list_incidents(IncidentQuery(status="resolved"))["total"],
        )
        where, params = _incident_query_sql(IncidentQuery(status="resolved"))
        self.assertIn("1=0", where)
        self.assertEqual((), params)
        detail = self.service.get_incident_detail(
            "example-system", "test", "tenant", "tenant-a", "a" * 64
        )
        self.assertIsNotNone(detail)
        self.assertEqual(1, len(detail["occurrences"]))
        analysis = self.service.analyze_incident(
            "example-system", "test", "tenant", "tenant-a", "a" * 64
        )
        self.assertIsNotNone(analysis)
        answer = self.service.answer_incident(
            "example-system", "test", "tenant", "tenant-a", "a" * 64, "What failed?"
        )
        self.assertIn("renderer TypeError", answer["answer"])

    def test_incident_update_is_published_and_sensitive_values_are_redacted(self) -> None:
        subscriber = self.service.hub.subscribe()
        try:
            self.service.ingest_incident(
                incident(
                    details={
                        "reason": "Authorization: Bearer abcdefghijklmnop",
                        "extra": {"safe": "objectKey=private/path"},
                    }
                )
            )
            signal = subscriber.get(timeout=1)
            self.assertEqual("incident.updated", signal["kind"])
            stored = self.store.list_incident_events(
                "example-system", "test", "tenant", "tenant-a", "a" * 64
            )[0]
            serialized = str(stored)
            self.assertNotIn("abcdefghijklmnop", serialized)
            self.assertNotIn("private/path", serialized)
        finally:
            self.service.hub.unsubscribe(subscriber)

    def test_per_instance_rate_limit_rejects_excess_burst(self) -> None:
        limited_store = MemoryEventStore()
        limited = ObserverService(
            limited_store,
            RuleAnalyzer(),
            incident_analyzer=_CountingIncidentAnalyzer(),
            incident_rate_per_minute=1,
            incident_rate_burst=2,
        )
        limited.start()
        try:
            limited.ingest_incident(incident(incident_id="rate-1"))
            limited.ingest_incident(incident(incident_id="rate-2"))
            with self.assertRaises(IncidentRateLimitExceeded):
                limited.ingest_incident(incident(incident_id="rate-3"))
        finally:
            limited.close()


class IncidentApiTests(unittest.TestCase):
    def setUp(self) -> None:
        settings = replace(
            Settings.from_env(),
            ingest_token="ingest-test-token",
            internal_token="internal-test-token",
            ingest_source_system="example-system",
            incident_analysis_cooldown_seconds=3600,
        )
        self.context = TestClient(create_app(settings=settings, store=MemoryEventStore()))
        self.client = self.context.__enter__()

    def tearDown(self) -> None:
        self.context.__exit__(None, None, None)

    def test_ingest_list_detail_and_reanalysis_are_token_separated(self) -> None:
        payload = IncidentBatch(incidents=[incident()]).model_dump(mode="json", by_alias=True)
        self.assertEqual(401, self.client.post("/v1/incidents:batch", json=payload).status_code)
        response = self.client.post(
            "/v1/incidents:batch",
            headers={"Authorization": "Bearer ingest-test-token"},
            json=payload,
        )
        self.assertEqual(200, response.status_code, response.text)
        self.assertEqual(1, response.json()["accepted"])

        internal = {"Authorization": "Bearer internal-test-token"}
        listed = self.client.get("/internal/v1/incidents", headers=internal)
        self.assertEqual(200, listed.status_code, listed.text)
        self.assertEqual(1, listed.json()["total"])
        self.assertEqual("open", listed.json()["items"][0]["status"])
        self.assertEqual(
            1,
            self.client.get(
                "/internal/v1/incidents", headers=internal, params={"status": "open"}
            ).json()["total"],
        )
        self.assertEqual(
            0,
            self.client.get(
                "/internal/v1/incidents", headers=internal, params={"status": "resolved"}
            ).json()["total"],
        )
        self.assertEqual(
            422,
            self.client.get(
                "/internal/v1/incidents", headers=internal, params={"status": "unknown"}
            ).status_code,
        )
        path = f"/internal/v1/incidents/example-system/test/tenant/tenant-a/{'a' * 64}"
        self.assertEqual(200, self.client.get(path, headers=internal).status_code)
        self.assertEqual(
            200,
            self.client.post(f"{path}/analysis:retry", headers=internal).status_code,
        )
        assistant = self.client.post(
            f"{path}/assistant:answer",
            headers=internal,
            json={"question": "What evidence explains this error?"},
        )
        self.assertEqual(200, assistant.status_code, assistant.text)
        self.assertTrue(assistant.json()["answer"]["evidence"])

        forged = incident().model_dump(mode="json", by_alias=True)
        forged["incidentId"] = "forged"
        forged["source"]["system"] = "other-system"
        denied = self.client.post(
            "/v1/incidents:batch",
            headers={"Authorization": "Bearer ingest-test-token"},
            json={"incidents": [forged]},
        )
        self.assertEqual(403, denied.status_code)

    def test_internal_detail_requires_exact_server_derived_scope(self) -> None:
        payload = IncidentBatch(
            incidents=[
                incident(incident_id="api-tenant-a", tenant_id="tenant-a"),
                incident(incident_id="api-tenant-b", tenant_id="tenant-b"),
            ]
        ).model_dump(mode="json", by_alias=True)
        response = self.client.post(
            "/v1/incidents:batch",
            headers={"Authorization": "Bearer ingest-test-token"},
            json=payload,
        )
        self.assertEqual(200, response.status_code, response.text)
        internal = {"Authorization": "Bearer internal-test-token"}
        listed = self.client.get(
            "/internal/v1/incidents",
            headers=internal,
            params={"scopeKind": "tenant", "scopeId": "tenant-a"},
        )
        self.assertEqual(1, listed.json()["total"])
        exact = f"/internal/v1/incidents/example-system/test/tenant/tenant-a/{'a' * 64}"
        forged = f"/internal/v1/incidents/example-system/test/tenant/forged/{'a' * 64}"
        invalid = f"/internal/v1/incidents/example-system/test/global/tenant-a/{'a' * 64}"
        self.assertEqual(200, self.client.get(exact, headers=internal).status_code)
        self.assertEqual(404, self.client.get(forged, headers=internal).status_code)
        self.assertEqual(422, self.client.get(invalid, headers=internal).status_code)


if __name__ == "__main__":
    unittest.main()
