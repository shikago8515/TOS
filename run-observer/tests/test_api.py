from __future__ import annotations

import json
import hashlib
import sys
import time
import unittest
from dataclasses import replace
from pathlib import Path
from unittest.mock import patch


ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from fastapi.testclient import TestClient  # noqa: E402

from app.config import Settings  # noqa: E402
from app.evidence_broker import EvidenceBrokerError  # noqa: E402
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

    def test_event_device_is_bound_to_the_active_helper_registration(self) -> None:
        headers = {"Authorization": "Bearer ingest-test-token"}
        registration = {
            "source": {
                "system": "example-system",
                "instanceId": "helper-bound",
                "environment": "test",
                "deviceId": "device-a",
            },
            "scope": {"tenantId": "tenant-a", "ownerUserId": "user-a"},
            "helperVersion": "1.0.0",
            "logicalSources": [],
        }
        self.assertEqual(
            200,
            self.client.post("/v1/helpers/register", headers=headers, json=registration).status_code,
        )
        event = {
            "schemaVersion": "1.0",
            "eventId": "event-bound-device",
            "source": {
                "system": "example-system",
                "instanceId": "helper-bound",
                "environment": "test",
            },
            "run": {"runId": "run-bound", "moduleId": "sample", "attemptId": "attempt-1"},
            "scope": {
                "tenantId": "tenant-a",
                "ownerUserId": "user-a",
                "deviceId": "device-a",
            },
            "sequence": 0,
            "type": "run.started",
            "occurredAt": "2026-08-30T00:00:00Z",
            "payload": {},
        }
        response = self.client.post("/v1/events:batch", headers=headers, json={"events": [event]})

        self.assertEqual(200, response.status_code, response.text)
        self.assertEqual("device-a", response.json()["runs"][0]["deviceId"])

    def test_forged_or_cross_owner_device_hint_is_removed_without_blocking_the_run(self) -> None:
        headers = {"Authorization": "Bearer ingest-test-token"}
        self.assertEqual(
            200,
            self.client.post(
                "/v1/helpers/register",
                headers=headers,
                json={
                    "source": {
                        "system": "example-system",
                        "instanceId": "helper-bound",
                        "environment": "test",
                        "deviceId": "device-a",
                    },
                    "scope": {"tenantId": "tenant-a", "ownerUserId": "user-a"},
                    "logicalSources": [],
                },
            ).status_code,
        )
        base = {
            "schemaVersion": "1.0",
            "source": {
                "system": "example-system",
                "instanceId": "helper-bound",
                "environment": "test",
            },
            "run": {"moduleId": "sample", "attemptId": "attempt-1"},
            "sequence": 0,
            "type": "run.started",
            "occurredAt": "2026-08-30T00:00:00Z",
            "payload": {},
        }
        events = [
            {
                **base,
                "eventId": "event-forged-device",
                "run": {**base["run"], "runId": "run-forged"},
                "scope": {
                    "tenantId": "tenant-a",
                    "ownerUserId": "user-a",
                    "deviceId": "device-forged",
                },
            },
            {
                **base,
                "eventId": "event-cross-owner",
                "run": {**base["run"], "runId": "run-cross-owner"},
                "scope": {
                    "tenantId": "tenant-a",
                    "ownerUserId": "user-b",
                    "deviceId": "device-a",
                },
            },
        ]
        response = self.client.post("/v1/events:batch", headers=headers, json={"events": events})

        self.assertEqual(200, response.status_code, response.text)
        self.assertTrue(all(not run["deviceId"] for run in response.json()["runs"]))

    def test_internal_list_uses_distinct_token(self) -> None:
        self.assertEqual(401, self.client.get("/internal/v1/runs").status_code)
        self.assertEqual(
            200,
            self.client.get(
                "/internal/v1/runs",
                headers={"Authorization": "Bearer internal-test-token"},
            ).status_code,
        )

    def test_error_log_export_requires_internal_token_and_returns_bounded_file(self) -> None:
        request_id = "11111111-1111-4111-8111-111111111111"
        endpoint = (
            f"/internal/v1/monitor/evidence-requests/{request_id}"
            ":authorize-error-log-export"
        )
        payload = {
            "tenantId": "tenant-a",
            "requesterUserId": "admin-a",
            "requesterName": "Admin A",
            "subjectUserId": "user-a",
        }
        self.assertEqual(401, self.client.post(endpoint, json=payload).status_code)

        authorized = {
            "requestId": request_id,
            "subjectUserId": "user-a",
            "source": {
                "sourceId": "electron.diagnostics",
                "component": "electron-main",
                "kind": "jsonl",
            },
            "lines": [
                {
                    "lineNumber": 18,
                    "level": "error",
                    "sourceId": "electron.diagnostics",
                    "message": "task failed [redacted]\\nsecond-line",
                }
            ],
            "lineCount": 1,
            "responseSha256": "a" * 64,
            "respondedAt": "2026-08-30T01:00:00+00:00",
            "responseExpiresAt": "2026-08-31T01:00:00+00:00",
        }
        broker = self.client.app.state.evidence_broker
        with patch.object(
            broker,
            "authorize_error_log_export",
            return_value=authorized,
        ) as authorize:
            response = self.client.post(
                endpoint,
                headers={"Authorization": "Bearer internal-test-token"},
                json=payload,
            )

        self.assertEqual(200, response.status_code, response.text)
        authorize.assert_called_once_with(
            request_id,
            tenant_id="tenant-a",
            requester_user_id="admin-a",
            requester_name="Admin A",
            subject_user_id="user-a",
        )
        body = response.json()
        self.assertEqual(True, body["ok"])
        exported = body["export"]
        self.assertEqual("tos-error-evidence-11111111.log", exported["filename"])
        self.assertEqual("text/plain; charset=utf-8", exported["contentType"])
        self.assertEqual("electron.diagnostics", exported["sourceId"])
        self.assertIs(True, exported["errorOnly"])
        self.assertEqual(1, exported["lineCount"])
        self.assertIn("# TOS ERROR EVIDENCE EXPORT v1", exported["content"])
        self.assertIn(
            "[line 18] ERROR task failed [redacted]\\nsecond-line",
            exported["content"],
        )
        encoded = exported["content"].encode("utf-8")
        self.assertLessEqual(len(encoded), 2 * 1024 * 1024)
        self.assertEqual(hashlib.sha256(encoded).hexdigest(), exported["sha256"])

    def test_error_log_export_rejects_browser_source_controls(self) -> None:
        request_id = "22222222-2222-4222-8222-222222222222"
        endpoint = (
            f"/internal/v1/monitor/evidence-requests/{request_id}"
            ":authorize-error-log-export"
        )
        broker = self.client.app.state.evidence_broker
        payload = {
            "tenantId": "tenant-a",
            "requesterUserId": "admin-a",
            "requesterName": "Admin A",
            "subjectUserId": "user-a",
            "sourceId": "arbitrary.file",
            "path": "C:/secret.txt",
            "levels": ["info"],
        }
        with patch.object(broker, "authorize_error_log_export") as authorize:
            response = self.client.post(
                endpoint,
                headers={"Authorization": "Bearer internal-test-token"},
                json=payload,
            )
        self.assertEqual(400, response.status_code, response.text)
        authorize.assert_not_called()
        self.assertNotIn("secret.txt", response.text)

    def test_error_log_export_formats_authorized_automation_module_source(self) -> None:
        request_id = "44444444-4444-4444-8444-444444444444"
        endpoint = (
            f"/internal/v1/monitor/evidence-requests/{request_id}"
            ":authorize-error-log-export"
        )
        payload = {
            "tenantId": "tenant-a",
            "requesterUserId": "admin-a",
            "requesterName": "Admin A",
            "subjectUserId": "user-a",
        }
        authorized = {
            "requestId": request_id,
            "subjectUserId": "user-a",
            "source": {
                "sourceId": "automation.shipping",
                "component": "shipping",
                "kind": "text",
            },
            "lines": [
                {
                    "lineNumber": 9,
                    "level": "error",
                    "sourceId": "automation.shipping",
                    "message": "download timeout",
                }
            ],
            "lineCount": 1,
            "responseSha256": "b" * 64,
            "respondedAt": "2026-08-30T01:00:00+00:00",
            "responseExpiresAt": "2026-08-31T01:00:00+00:00",
        }
        with patch.object(
            self.client.app.state.evidence_broker,
            "authorize_error_log_export",
            return_value=authorized,
        ):
            response = self.client.post(
                endpoint,
                headers={"Authorization": "Bearer internal-test-token"},
                json=payload,
            )

        self.assertEqual(200, response.status_code, response.text)
        exported = response.json()["export"]
        self.assertEqual("automation.shipping", exported["sourceId"])
        self.assertIn("# sourceId: automation.shipping", exported["content"])
        self.assertIn("[line 9] ERROR download timeout", exported["content"])

    def test_error_log_export_maps_denials_without_leaking_evidence(self) -> None:
        request_id = "33333333-3333-4333-8333-333333333333"
        endpoint = (
            f"/internal/v1/monitor/evidence-requests/{request_id}"
            ":authorize-error-log-export"
        )
        headers = {"Authorization": "Bearer internal-test-token"}
        payload = {
            "tenantId": "tenant-a",
            "requesterUserId": "admin-a",
            "requesterName": "Admin A",
            "subjectUserId": "user-a",
        }
        broker = self.client.app.state.evidence_broker
        cases = [
            ("evidence_export_scope_mismatch", 403),
            ("evidence_export_source_denied", 403),
            ("evidence_export_levels_denied", 403),
            ("evidence_export_binding_denied", 403),
            ("evidence_export_not_found", 404),
            ("evidence_export_not_fulfilled", 409),
            ("evidence_export_integrity_mismatch", 409),
            ("evidence_export_response_invalid", 409),
            ("evidence_export_expired", 410),
        ]
        for reason, expected_status in cases:
            with self.subTest(reason=reason), patch.object(
                broker,
                "authorize_error_log_export",
                side_effect=EvidenceBrokerError(reason),
            ):
                response = self.client.post(endpoint, headers=headers, json=payload)
            self.assertEqual(expected_status, response.status_code, response.text)
            self.assertNotIn("task failed", response.text)
            self.assertNotIn("diagnostics.jsonl", response.text)

    def test_complete_log_file_export_requires_scope_and_preserves_truncation(self) -> None:
        request_id = "55555555-5555-4555-8555-555555555555"
        endpoint = (
            f"/internal/v1/monitor/evidence-requests/{request_id}"
            ":authorize-log-file-export"
        )
        payload = {
            "tenantId": "tenant-a",
            "requesterUserId": "admin-a",
            "requesterName": "Admin A",
            "subjectUserId": "user-a",
        }
        self.assertEqual(401, self.client.post(endpoint, json=payload).status_code)
        content = "launcher info\n[redacted]\n"
        encoded = content.encode("utf-8")
        authorized = {
            "requestId": request_id,
            "subjectUserId": "user-a",
            "source": {
                "sourceId": "automation.launcher",
                "component": "automation-launcher",
                "kind": "text",
            },
            "filename": "tos-launcher-55555555.log",
            "content": content,
            "contentType": "text/plain; charset=utf-8",
            "lineCount": 2,
            "sizeBytes": len(encoded),
            "sha256": hashlib.sha256(encoded).hexdigest(),
            "truncated": True,
            "redacted": True,
            "responseSha256": "c" * 64,
            "respondedAt": "2026-08-30T01:00:00+00:00",
            "responseExpiresAt": "2026-08-31T01:00:00+00:00",
        }
        broker = self.client.app.state.evidence_broker
        with patch.object(
            broker,
            "authorize_log_file_export",
            return_value=authorized,
        ) as authorize:
            response = self.client.post(
                endpoint,
                headers={"Authorization": "Bearer internal-test-token"},
                json=payload,
            )

        self.assertEqual(200, response.status_code, response.text)
        authorize.assert_called_once_with(
            request_id,
            tenant_id="tenant-a",
            requester_user_id="admin-a",
            requester_name="Admin A",
            subject_user_id="user-a",
        )
        exported = response.json()["export"]
        self.assertEqual("automation.launcher", exported["sourceId"])
        self.assertEqual(content, exported["content"])
        self.assertEqual(len(encoded), exported["sizeBytes"])
        self.assertTrue(exported["truncated"])
        self.assertTrue(exported["redacted"])

        with patch.object(broker, "authorize_log_file_export") as authorize:
            rejected = self.client.post(
                endpoint,
                headers={"Authorization": "Bearer internal-test-token"},
                json={**payload, "sourceId": "arbitrary", "path": "C:/secret.log"},
            )
        self.assertEqual(400, rejected.status_code, rejected.text)
        authorize.assert_not_called()
        self.assertNotIn("secret.log", rejected.text)

    def test_complete_log_file_export_maps_scope_and_expiry_errors(self) -> None:
        request_id = "66666666-6666-4666-8666-666666666666"
        endpoint = (
            f"/internal/v1/monitor/evidence-requests/{request_id}"
            ":authorize-log-file-export"
        )
        headers = {"Authorization": "Bearer internal-test-token"}
        payload = {
            "tenantId": "tenant-a",
            "requesterUserId": "admin-a",
            "requesterName": "Admin A",
            "subjectUserId": "user-a",
        }
        cases = [
            ("log_file_export_scope_mismatch", 403),
            ("log_file_export_source_denied", 403),
            ("log_file_export_not_found", 404),
            ("log_file_export_not_fulfilled", 409),
            ("log_file_export_integrity_mismatch", 409),
            ("log_file_export_response_invalid", 409),
            ("log_file_export_expired", 410),
        ]
        broker = self.client.app.state.evidence_broker
        for reason, expected_status in cases:
            with self.subTest(reason=reason), patch.object(
                broker,
                "authorize_log_file_export",
                side_effect=EvidenceBrokerError(reason),
            ):
                response = self.client.post(endpoint, headers=headers, json=payload)
            self.assertEqual(expected_status, response.status_code, response.text)
            self.assertNotIn("C:/", response.text)

    def test_global_monitor_assistant_is_not_tied_to_selected_run(self) -> None:
        ingest_headers = {"Authorization": "Bearer ingest-test-token"}
        internal_headers = {"Authorization": "Bearer internal-test-token"}
        base = {
            "schemaVersion": "1.0",
            "source": {
                "system": "example-system",
                "instanceId": "helper-jane",
                "environment": "test",
            },
            "run": {"runId": "jane-run", "moduleId": "packing", "attemptId": "attempt-1"},
            "scope": {"tenantId": "tenant-a", "ownerUserId": "user-jane", "ownerName": "Jane"},
            "occurredAt": "2026-08-29T01:00:00Z",
        }
        events = [
            {**base, "eventId": "jane-run-start", "sequence": 0, "type": "run.started", "payload": {}},
            {
                **base,
                "eventId": "jane-run-failed",
                "sequence": 1,
                "type": "run.failed",
                "payload": {"message": "timeout"},
            },
        ]
        self.assertEqual(
            200,
            self.client.post("/v1/events:batch", headers=ingest_headers, json={"events": events}).status_code,
        )
        self.assertEqual(
            401,
            self.client.post(
                "/internal/v1/monitor/assistant:answer",
                json={"tenantId": "tenant-a", "requesterUserId": "admin-a", "question": "Jane 最近七天有什么错误"},
            ).status_code,
        )
        response = self.client.post(
            "/internal/v1/monitor/assistant:answer",
            headers=internal_headers,
            json={
                "tenantId": "tenant-a",
                "requesterUserId": "admin-a",
                "question": "Jane 最近七天有什么错误",
            },
        )
        self.assertEqual(200, response.status_code, response.text)
        answer = response.json()["answer"]
        self.assertEqual("user-jane", answer["subject"]["userId"])
        self.assertEqual(1, answer["summary"]["failureRuns"])
        self.assertEqual(
            ["resolve_user", "aggregate_user_failures", "list_user_runs"],
            [item["tool"] for item in answer["toolTrace"]],
        )

    def test_monitor_conversation_api_persists_scope_and_rejects_archived_ask(self) -> None:
        headers = {"Authorization": "Bearer internal-test-token"}
        identity = {
            "tenantId": "tenant-a",
            "requesterUserId": "admin-a",
            "requesterName": "Admin A",
        }
        created = self.client.post(
            "/internal/v1/monitor/conversations",
            headers=headers,
            json={**identity, "subjectUserId": "user-jane"},
        )
        self.assertEqual(200, created.status_code, created.text)
        conversation_id = created.json()["conversation"]["conversationId"]

        listed = self.client.get(
            "/internal/v1/monitor/conversations",
            headers=headers,
            params={
                "tenantId": "tenant-a",
                "requesterUserId": "admin-a",
                "subjectUserId": "user-jane",
            },
        )
        self.assertEqual([conversation_id], [item["conversationId"] for item in listed.json()["items"]])

        evidence_denied = self.client.post(
            f"/internal/v1/monitor/conversations/{conversation_id}/turns:ask",
            headers=headers,
            json={**identity, "question": "请读取本机日志并分析原因"},
        )
        self.assertEqual(403, evidence_denied.status_code, evidence_denied.text)

        asked = self.client.post(
            f"/internal/v1/monitor/conversations/{conversation_id}/turns:ask",
            headers=headers,
            json={**identity, "question": "最近有什么错误"},
        )
        self.assertEqual(200, asked.status_code, asked.text)
        self.assertEqual("user-jane", asked.json()["answer"]["subject"]["userId"])

        history = self.client.get(
            f"/internal/v1/monitor/conversations/{conversation_id}/turns",
            headers=headers,
            params={"tenantId": "tenant-a", "requesterUserId": "admin-a"},
        )
        self.assertEqual(["user", "assistant"], [item["role"] for item in history.json()["items"]])

        hidden = self.client.get(
            f"/internal/v1/monitor/conversations/{conversation_id}/turns",
            headers=headers,
            params={"tenantId": "tenant-a", "requesterUserId": "admin-b"},
        )
        self.assertEqual(404, hidden.status_code)

        archived = self.client.post(
            f"/internal/v1/monitor/conversations/{conversation_id}:archive",
            headers=headers,
            json=identity,
        )
        self.assertEqual("archived", archived.json()["conversation"]["status"])
        rejected = self.client.post(
            f"/internal/v1/monitor/conversations/{conversation_id}/turns:ask",
            headers=headers,
            json={**identity, "question": "再试一次"},
        )
        self.assertEqual(409, rejected.status_code)

        analysis = self.client.get(
            "/internal/v1/monitor/analysis",
            headers=headers,
            params={"tenantId": "tenant-a"},
        )
        self.assertEqual(200, analysis.status_code, analysis.text)
        self.assertEqual("structured_run_telemetry", analysis.json()["dataSource"])

    def test_monitor_conversation_turn_run_streams_and_replays_terminal_events(self) -> None:
        headers = {"Authorization": "Bearer internal-test-token"}
        identity = {
            "tenantId": "tenant-a",
            "requesterUserId": "admin-a",
            "requesterName": "Admin A",
        }
        created = self.client.post(
            "/internal/v1/monitor/conversations",
            headers=headers,
            json={**identity, "subjectUserId": "user-jane"},
        )
        conversation_id = created.json()["conversation"]["conversationId"]
        started = self.client.post(
            f"/internal/v1/monitor/conversations/{conversation_id}/turn-runs",
            headers=headers,
            json={**identity, "question": "列出这个用户最近运行记录"},
        )
        self.assertEqual(202, started.status_code, started.text)
        turn_run_id = started.json()["turnRun"]["turnRunId"]
        stream_url = (
            f"/internal/v1/monitor/conversations/{conversation_id}"
            f"/turn-runs/{turn_run_id}/events"
        )
        streamed = self.client.get(
            stream_url,
            headers=headers,
            params={"tenantId": "tenant-a", "requesterUserId": "admin-a"},
        )
        self.assertEqual(200, streamed.status_code, streamed.text)
        self.assertTrue(streamed.headers["content-type"].startswith("text/event-stream"))
        events = [
            json.loads(line[6:])
            for line in streamed.text.splitlines()
            if line.startswith("data: ")
        ]
        self.assertEqual("turn.queued", events[0]["type"])
        self.assertEqual("turn.completed", events[-1]["type"])
        self.assertIn("tool.started", [item["type"] for item in events])
        completed = next(item for item in events if item["type"] == "assistant.completed")
        self.assertIn("userTurn", completed["payload"]["result"])
        self.assertIn("assistantTurn", completed["payload"]["result"])
        self.assertIn("answer", completed["payload"]["result"])
        self.assertEqual(completed["payload"], completed["data"])

        replay_from = events[1]["eventId"]
        replayed = self.client.get(
            stream_url,
            headers={**headers, "Last-Event-ID": replay_from},
            params={"tenantId": "tenant-a", "requesterUserId": "admin-a"},
        )
        replay_events = [
            json.loads(line[6:])
            for line in replayed.text.splitlines()
            if line.startswith("data: ")
        ]
        self.assertTrue(
            all(item["seq"] > events[1]["seq"] for item in replay_events)
        )
        self.assertEqual("turn.completed", replay_events[-1]["type"])

        hidden = self.client.get(
            stream_url,
            headers=headers,
            params={"tenantId": "tenant-a", "requesterUserId": "admin-b"},
        )
        self.assertEqual(404, hidden.status_code)

    def test_monitor_conversation_turn_stream_emits_heartbeat_while_tool_runs(self) -> None:
        headers = {"Authorization": "Bearer internal-test-token"}
        identity = {
            "tenantId": "tenant-a",
            "requesterUserId": "admin-a",
            "requesterName": "Admin A",
        }
        created = self.client.post(
            "/internal/v1/monitor/conversations",
            headers=headers,
            json={**identity, "subjectUserId": "user-jane"},
        ).json()["conversation"]
        monitor = self.client.app.state.monitor_conversation_service._global_monitor
        original = monitor.list_user_runs

        def delayed_answer(**kwargs):
            time.sleep(1.2)
            return original(**kwargs)

        monitor.list_user_runs = delayed_answer
        try:
            started = self.client.post(
                f"/internal/v1/monitor/conversations/{created['conversationId']}/turn-runs",
                headers=headers,
                json={**identity, "question": "列出这个用户最近运行记录"},
            ).json()["turnRun"]
            streamed = self.client.get(
                (
                    f"/internal/v1/monitor/conversations/{created['conversationId']}"
                    f"/turn-runs/{started['turnRunId']}/events"
                ),
                headers=headers,
                params={
                    "tenantId": "tenant-a",
                    "requesterUserId": "admin-a",
                    "heartbeatSeconds": 1,
                },
            )
        finally:
            monitor.list_user_runs = original
        self.assertEqual(200, streamed.status_code, streamed.text)
        self.assertIn(": heartbeat ", streamed.text)
        self.assertIn("event: turn.completed", streamed.text)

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
        leased_request = poll.json()["requests"][0]
        self.assertEqual(request_id, leased_request["requestId"])
        response = self.client.post(
            "/v1/evidence-responses",
            headers=ingest_headers,
            json={
                "source": {"system": "example-system", "environment": "test", "instanceId": "helper-a"},
                "scope": {"tenantId": "tenant-a", "ownerUserId": "user-a"},
                "response": {
                    "requestId": request_id,
                    "leaseId": leased_request["leaseId"],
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
