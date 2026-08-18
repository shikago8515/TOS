from __future__ import annotations

import sys
import unittest
from dataclasses import replace
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from fastapi.testclient import TestClient  # noqa: E402

from app.config import Settings  # noqa: E402
from app.main import create_app  # noqa: E402
from app.evidence_contracts import EvidenceRequestSpec  # noqa: E402
from app.store import MemoryEventStore  # noqa: E402


class ObserverApiTests(unittest.TestCase):
    def setUp(self) -> None:
        settings = replace(
            Settings.from_env(),
            ingest_token="ingest-test-token",
            internal_token="internal-test-token",
            ingest_source_system="example-system",
        )
        self.client_context = TestClient(create_app(settings=settings, store=MemoryEventStore()))
        self.client = self.client_context.__enter__()

    def tearDown(self) -> None:
        self.client_context.__exit__(None, None, None)

    def test_ingest_requires_service_token_and_source_binding(self) -> None:
        payload = {
            "events": [{
                "schemaVersion": "1.0",
                "eventId": "event-0001",
                "source": {"system": "example-system", "instanceId": "helper-a", "environment": "test"},
                "run": {"runId": "run-1", "moduleId": "sample", "attemptId": "attempt-1"},
                "sequence": 0,
                "type": "run.started",
                "occurredAt": "2026-08-13T00:00:00Z",
                "payload": {},
            }]
        }
        self.assertEqual(401, self.client.post("/v1/events:batch", json=payload).status_code)
        response = self.client.post(
            "/v1/events:batch",
            headers={"Authorization": "Bearer ingest-test-token"},
            json=payload,
        )
        self.assertEqual(200, response.status_code, response.text)

        payload["events"][0]["eventId"] = "event-0002"
        payload["events"][0]["source"]["system"] = "forged-system"
        forbidden = self.client.post(
            "/v1/events:batch",
            headers={"Authorization": "Bearer ingest-test-token"},
            json=payload,
        )
        self.assertEqual(403, forbidden.status_code)

    def test_internal_list_uses_distinct_token(self) -> None:
        self.assertEqual(401, self.client.get("/internal/v1/runs").status_code)
        self.assertEqual(
            200,
            self.client.get(
                "/internal/v1/runs",
                headers={"Authorization": "Bearer internal-test-token"},
            ).status_code,
        )

    def test_business_follow_up_is_filterable_and_admin_audited(self) -> None:
        ingest_headers = {"Authorization": "Bearer ingest-test-token"}
        internal_headers = {"Authorization": "Bearer internal-test-token"}
        base_event = {
            "schemaVersion": "1.0",
            "source": {"system": "example-system", "instanceId": "helper-a", "environment": "test"},
            "run": {"runId": "business-run", "moduleId": "excel-check", "attemptId": "attempt-1"},
            "scope": {"tenantId": "tenant-a"},
            "occurredAt": "2026-08-13T00:00:00Z",
        }
        started = {**base_event, "eventId": "business-started", "sequence": 0, "type": "run.started", "payload": {}}
        partial = {
            **base_event,
            "eventId": "business-partial",
            "sequence": 1,
            "type": "run.partial",
            "payload": {
                "failureDomain": "business",
                "completionReason": "business_data_missing",
                "completedCount": 8,
                "missingCount": 2,
                "totalCount": 10,
            },
        }
        response = self.client.post(
            "/v1/events:batch",
            headers=ingest_headers,
            json={"events": [started, partial]},
        )
        self.assertEqual(200, response.status_code, response.text)
        key = response.json()["runs"][-1]["canonicalRunKey"]

        listed = self.client.get(
            "/internal/v1/runs?outcomeCategory=business_incomplete&businessStatus=pending",
            headers=internal_headers,
        )
        self.assertEqual(1, listed.json()["total"])
        self.assertEqual("pending", listed.json()["items"][0]["businessStatus"])

        updated = self.client.post(
            f"/internal/v1/runs/by-key/{key}/business-follow-up",
            headers=internal_headers,
            json={
                "status": "acknowledged",
                "actorId": "admin-1",
                "actorName": "Admin",
                "note": "Reviewed",
            },
        )
        self.assertEqual(200, updated.status_code, updated.text)
        self.assertEqual("acknowledged", updated.json()["run"]["businessStatus"])
        detail = self.client.get(f"/internal/v1/runs/by-key/{key}", headers=internal_headers)
        self.assertEqual("Admin", detail.json()["businessFollowUpEvents"][0]["actorName"])

    def test_canonical_run_endpoint_disambiguates_reused_run_id(self) -> None:
        ingest_headers = {"Authorization": "Bearer ingest-test-token"}
        internal_headers = {"Authorization": "Bearer internal-test-token"}
        keys: dict[str, str] = {}
        for index, tenant in enumerate(("tenant-a", "tenant-b"), start=1):
            payload = {
                "events": [
                    {
                        "schemaVersion": "1.0",
                        "eventId": f"scoped-event-{index}",
                        "source": {
                            "system": "example-system",
                            "instanceId": f"helper-{tenant}",
                            "environment": "test",
                        },
                        "run": {
                            "runId": "reused-run",
                            "moduleId": "sample",
                            "attemptId": "attempt-1",
                        },
                        "scope": {"tenantId": tenant, "ownerUserId": f"user-{tenant}"},
                        "sequence": 0,
                        "type": "run.started",
                        "occurredAt": f"2026-08-13T00:00:0{index}Z",
                        "payload": {},
                    }
                ]
            }
            response = self.client.post(
                "/v1/events:batch", headers=ingest_headers, json=payload
            )
            self.assertEqual(200, response.status_code, response.text)
            keys[tenant] = response.json()["runs"][0]["canonicalRunKey"]

        ambiguous = self.client.get(
            "/internal/v1/runs/example-system/test/reused-run",
            headers=internal_headers,
        )
        self.assertEqual(409, ambiguous.status_code, ambiguous.text)
        for tenant, key in keys.items():
            exact = self.client.get(
                f"/internal/v1/runs/by-key/{key}", headers=internal_headers
            )
            self.assertEqual(200, exact.status_code, exact.text)
            self.assertEqual(tenant, exact.json()["run"]["scopeId"])

        listed = self.client.get(
            "/internal/v1/runs", headers=internal_headers
        )
        self.assertEqual(200, listed.status_code, listed.text)
        self.assertEqual(set(keys.values()), {
            item["canonicalRunKey"] for item in listed.json()["items"]
        })

    def test_helper_evidence_channel_uses_ingest_token_and_exact_scope(self) -> None:
        ingest_headers = {"Authorization": "Bearer ingest-test-token"}
        registration = {
            "source": {"system": "example-system", "environment": "test", "instanceId": "helper-a"},
            "scope": {"tenantId": "tenant-a", "ownerUserId": "user-a"},
            "helperVersion": "1.0.0",
            "capabilities": {"adaptiveCursor": True},
            "logicalSources": [
                {
                    "sourceId": "automation.sample",
                    "kind": "text",
                    "component": "sample",
                    "label": "Sample",
                    "capabilities": ["search", "cursor-after"],
                }
            ],
        }
        self.assertEqual(401, self.client.post("/v1/helpers/register", json=registration).status_code)
        self.assertEqual(
            200,
            self.client.post("/v1/helpers/register", headers=ingest_headers, json=registration).status_code,
        )
        request_id = self.client.app.state.evidence_broker.enqueue(
            EvidenceRequestSpec.model_validate(
                {
                    "sourceSystem": "example-system",
                    "environment": "test",
                    "instanceId": "helper-a",
                    "tenantId": "tenant-a",
                    "ownerUserId": "user-a",
                    "runId": "run-1",
                    "component": "sample",
                    "investigationId": "investigation-1",
                }
            )
        )
        poll = self.client.get(
            "/v1/evidence-requests/poll",
            headers=ingest_headers,
            params={
                "sourceSystem": "example-system",
                "environment": "test",
                "instanceId": "helper-a",
                "tenantId": "tenant-a",
                "ownerUserId": "user-a",
                "waitSeconds": 0,
            },
        )
        self.assertEqual(200, poll.status_code, poll.text)
        self.assertEqual(request_id, poll.json()["requests"][0]["requestId"])
        response = self.client.post(
            "/v1/evidence-responses",
            headers=ingest_headers,
            json={
                "source": {"system": "example-system", "environment": "test", "instanceId": "helper-a"},
                "scope": {"tenantId": "tenant-a", "ownerUserId": "user-a"},
                "response": {
                    "requestId": request_id,
                    "status": "fulfilled",
                    "returnedBytes": 0,
                    "evidence": {
                        "source": registration["logicalSources"][0],
                        "lines": [],
                        "refs": [],
                        "sourceTruncated": False,
                    },
                },
            },
        )
        self.assertEqual(200, response.status_code, response.text)
        self.assertTrue(response.json()["accepted"])

    def test_assistant_answer_requires_internal_token_and_uses_run_evidence(self) -> None:
        headers = {"Authorization": "Bearer ingest-test-token"}
        payload = {
            "events": [
                {
                    "schemaVersion": "1.0",
                    "eventId": "assistant-event-1",
                    "source": {
                        "system": "example-system",
                        "instanceId": "helper-a",
                        "environment": "test",
                    },
                    "run": {"runId": "assistant-run", "moduleId": "sample", "attemptId": "attempt-1"},
                    "sequence": 0,
                    "type": "run.started",
                    "occurredAt": "2026-08-13T00:00:00Z",
                    "payload": {"message": "network timeout while opening page"},
                }
            ]
        }
        self.assertEqual(200, self.client.post("/v1/events:batch", headers=headers, json=payload).status_code)
        endpoint = "/internal/v1/runs/example-system/test/assistant-run/assistant:answer"
        self.assertEqual(401, self.client.post(endpoint, json={"question": "Why?"}).status_code)
        response = self.client.post(
            endpoint,
            headers={"Authorization": "Bearer internal-test-token"},
            json={"question": "Why did the run stop?"},
        )
        self.assertEqual(200, response.status_code, response.text)
        answer = response.json()["answer"]
        self.assertEqual("assistant-run", answer["runId"])
        self.assertTrue(answer["evidence"])

        trace_store = self.client.app.state.observer_service.agent_runtime.store
        trace_task = trace_store.list_tasks(correlation_id="assistant-run")[0]
        trace_events = trace_store.list_events(trace_task["task_id"])
        self.assertFalse(any(item["event_type"].startswith("tool.") for item in trace_events))


if __name__ == "__main__":
    unittest.main()
