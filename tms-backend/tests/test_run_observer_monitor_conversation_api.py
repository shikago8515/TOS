from __future__ import annotations

import hashlib
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock, patch

from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient


BACKEND_ROOT = Path(__file__).resolve().parents[1]
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from api import run_observer_api  # noqa: E402
from utils.request_identity import (  # noqa: E402
    DataScope,
    require_run_evidence_data_scope,
    require_run_monitor_data_scope,
)


TENANT_SCOPE = DataScope(
    tenant_id="tenant-a",
    user_id="admin-a",
    username="Admin A",
    permissions=("run.monitor.view",),
    visibility="tenant",
)
EVIDENCE_SCOPE = DataScope(
    tenant_id="tenant-a",
    user_id="admin-a",
    username="Admin A",
    permissions=("run.monitor.view", "run.monitor.evidence.read"),
    visibility="tenant",
)
CONVERSATION_ID = "7d94a7c2-e947-4db1-90f8-da5996b8bd1e"
TURN_RUN_ID = "6904e27b-39e5-4a24-ae87-c6d4bd8b74bb"
EVIDENCE_REQUEST_ID = "d03b920b-5be6-4be0-990c-d34e48f8a7dd"
DYNAMIC_LOG_SOURCE = "automation.shipping-automation-demo-local-cache.err"


class RunObserverMonitorConversationApiTests(unittest.TestCase):
    def setUp(self) -> None:
        async def stream_turn_run_events(*_args, **_kwargs):
            yield (
                f"id: {TURN_RUN_ID}:2\n"
                "event: turn.completed\n"
                f'data: {{"eventId":"{TURN_RUN_ID}:2",'
                '"type":"turn.completed"}\n\n'
            ).encode("utf-8")

        conversation = {
            "conversationId": CONVERSATION_ID,
            "subjectUserId": "user-jane",
            "title": "新诊断会话",
            "status": "active",
            "turnCount": 0,
        }
        error_log_content = "[2026-08-30T08:00:00Z] ERROR task failed [redacted]\n"
        self.error_log_export = {
            "filename": f"tos-error-log-{EVIDENCE_REQUEST_ID}.log",
            "content": error_log_content,
            "contentType": "text/plain; charset=utf-8",
            "lineCount": 1,
            "sha256": hashlib.sha256(error_log_content.encode("utf-8")).hexdigest(),
            "expiresAt": "2026-08-30T08:10:00+00:00",
            "sourceId": "electron.diagnostics",
            "errorOnly": True,
        }
        log_file_content = (
            "[2026-08-30T08:00:00Z] INFO launcher started [redacted]\n"
            "[2026-08-30T08:01:00Z] ERROR task failed [redacted]\n"
        )
        self.log_file_export = {
            "requestId": EVIDENCE_REQUEST_ID,
            "filename": "shipping-automation-demo-local-cache-3.32.err.log",
            "content": log_file_content,
            "contentType": "text/plain; charset=utf-8",
            "lineCount": 2,
            "sizeBytes": len(log_file_content.encode("utf-8")),
            "sha256": hashlib.sha256(log_file_content.encode("utf-8")).hexdigest(),
            "expiresAt": "2099-08-30T08:10:00+00:00",
            "sourceId": DYNAMIC_LOG_SOURCE,
            "truncated": False,
            "redacted": True,
        }
        self.bridge = SimpleNamespace(
            analyze_global_monitor=AsyncMock(
                return_value={
                    "ok": True,
                    "totalRuns": 2,
                    "failureRuns": 1,
                    "dataSource": "structured_run_telemetry",
                    "userSummaries": [],
                }
            ),
            list_monitor_conversations=AsyncMock(
                return_value={"ok": True, "items": [conversation], "total": 1}
            ),
            create_monitor_conversation=AsyncMock(
                return_value={"ok": True, "conversation": conversation}
            ),
            archive_monitor_conversation=AsyncMock(
                return_value={
                    "ok": True,
                    "conversation": {**conversation, "status": "archived"},
                }
            ),
            list_monitor_conversation_turns=AsyncMock(
                return_value={
                    "ok": True,
                    "conversation": conversation,
                    "items": [],
                    "total": 0,
                }
            ),
            ask_monitor_conversation=AsyncMock(
                return_value={
                    "ok": True,
                    "conversation": conversation,
                    "userTurn": {"role": "user", "content": "最近有什么错误"},
                    "assistantTurn": {"role": "assistant", "content": "1 次失败"},
                    "answer": {"text": "1 次失败"},
                }
            ),
            start_monitor_conversation_turn_run=AsyncMock(
                return_value={
                    "ok": True,
                    "turnRun": {
                        "turnRunId": TURN_RUN_ID,
                        "conversationId": CONVERSATION_ID,
                        "status": "queued",
                    },
                }
            ),
            stream_monitor_conversation_turn_run_events=Mock(
                side_effect=stream_turn_run_events
            ),
            authorize_monitor_error_log_export=AsyncMock(
                return_value={"ok": True, "export": self.error_log_export}
            ),
            authorize_monitor_log_file_export=AsyncMock(
                return_value={"ok": True, "export": self.log_file_export}
            ),
        )
        self.bridge_patch = patch.object(run_observer_api, "bridge", self.bridge)
        self.bridge_patch.start()
        self.app = FastAPI()
        self.app.include_router(run_observer_api.router, prefix="/api")
        self.app.dependency_overrides[require_run_monitor_data_scope] = lambda: TENANT_SCOPE
        self.app.dependency_overrides[require_run_evidence_data_scope] = (
            lambda: EVIDENCE_SCOPE
        )
        self.client = TestClient(self.app)

    def tearDown(self) -> None:
        self.client.close()
        self.bridge_patch.stop()

    def test_analysis_uses_trusted_tenant_and_structured_filters(self) -> None:
        response = self.client.get(
            "/api/admin/run-observer/monitor/analysis"
            "?subjectUserId=user-jane&workspaceId=workspace-a"
            "&dateFrom=2026-08-20T00:00:00%2B08:00"
        )
        self.assertEqual(200, response.status_code, response.text)
        forwarded = self.bridge.analyze_global_monitor.await_args.args[0]
        self.assertEqual("tenant-a", forwarded["tenantId"])
        self.assertEqual("user-jane", forwarded["subjectUserId"])
        self.assertEqual("workspace-a", forwarded["workspaceId"])
        self.assertEqual("2026-08-19T16:00:00+00:00", forwarded["dateFrom"])

    def test_conversation_identity_is_injected_and_subject_is_bound_at_create(self) -> None:
        created = self.client.post(
            "/api/admin/run-observer/monitor/conversations",
            json={"subjectUserId": "user-jane", "title": " Jane 运行诊断 "},
        )
        listed = self.client.get(
            "/api/admin/run-observer/monitor/conversations?subjectUserId=user-jane"
        )
        self.assertEqual(200, created.status_code, created.text)
        self.assertEqual(200, listed.status_code, listed.text)
        create_payload = self.bridge.create_monitor_conversation.await_args.args[0]
        self.assertEqual("tenant-a", create_payload["tenantId"])
        self.assertEqual("admin-a", create_payload["requesterUserId"])
        self.assertEqual("user-jane", create_payload["subjectUserId"])
        list_query = self.bridge.list_monitor_conversations.await_args.args[0]
        self.assertEqual("tenant-a", list_query["tenantId"])
        self.assertEqual("admin-a", list_query["requesterUserId"])

    def test_ask_does_not_accept_a_replacement_subject(self) -> None:
        response = self.client.post(
            f"/api/admin/run-observer/monitor/conversations/{CONVERSATION_ID}/turns:ask",
            json={
                "question": " 最近有什么错误 ",
                "workspaceId": "workspace-a",
                "dateTo": "2026-08-27T00:00:00+08:00",
            },
        )
        self.assertEqual(200, response.status_code, response.text)
        conversation_id, payload = self.bridge.ask_monitor_conversation.await_args.args
        self.assertEqual(CONVERSATION_ID, conversation_id)
        self.assertEqual("tenant-a", payload["tenantId"])
        self.assertEqual("admin-a", payload["requesterUserId"])
        self.assertEqual("最近有什么错误", payload["question"])
        self.assertFalse(payload["allowEvidence"])
        self.assertNotIn("subjectUserId", payload)

    def test_ask_injects_evidence_permission_from_trusted_scope(self) -> None:
        self.app.dependency_overrides[require_run_monitor_data_scope] = (
            lambda: EVIDENCE_SCOPE
        )
        response = self.client.post(
            f"/api/admin/run-observer/monitor/conversations/{CONVERSATION_ID}/turns:ask",
            json={"question": "请读取本机日志并分析"},
        )
        self.assertEqual(200, response.status_code, response.text)
        payload = self.bridge.ask_monitor_conversation.await_args.args[1]
        self.assertTrue(payload["allowEvidence"])

    def test_turn_run_injects_trusted_identity_and_ignores_forged_query_scope(self) -> None:
        response = self.client.post(
            f"/api/admin/run-observer/monitor/conversations/{CONVERSATION_ID}"
            "/turn-runs?tenantId=tenant-evil&requesterUserId=attacker",
            json={
                "question": " 检查最近失败 ",
                "workspaceId": "workspace-a",
                "dateFrom": "2026-08-20T00:00:00+08:00",
            },
        )

        self.assertEqual(202, response.status_code, response.text)
        conversation_id, payload = (
            self.bridge.start_monitor_conversation_turn_run.await_args.args
        )
        self.assertEqual(CONVERSATION_ID, conversation_id)
        self.assertEqual("tenant-a", payload["tenantId"])
        self.assertEqual("admin-a", payload["requesterUserId"])
        self.assertEqual("Admin A", payload["requesterName"])
        self.assertEqual("检查最近失败", payload["question"])
        self.assertEqual("2026-08-19T16:00:00+00:00", payload["dateFrom"])
        self.assertFalse(payload["allowEvidence"])

    def test_turn_run_permission_is_trusted_and_cannot_be_forged_in_body(self) -> None:
        self.app.dependency_overrides[require_run_monitor_data_scope] = (
            lambda: EVIDENCE_SCOPE
        )
        endpoint = (
            f"/api/admin/run-observer/monitor/conversations/{CONVERSATION_ID}"
            "/turn-runs"
        )
        allowed = self.client.post(endpoint, json={"question": "读取日志"})
        forged = self.client.post(
            endpoint,
            json={
                "question": "读取日志",
                "tenantId": "tenant-evil",
                "requesterUserId": "attacker",
                "allowEvidence": False,
            },
        )

        self.assertEqual(202, allowed.status_code, allowed.text)
        payload = self.bridge.start_monitor_conversation_turn_run.await_args.args[1]
        self.assertTrue(payload["allowEvidence"])
        self.assertEqual(422, forged.status_code)
        self.bridge.start_monitor_conversation_turn_run.assert_awaited_once()

    def test_turn_run_sse_forwards_cursor_and_preserves_no_buffer_headers(self) -> None:
        response = self.client.get(
            f"/api/admin/run-observer/monitor/conversations/{CONVERSATION_ID}"
            f"/turn-runs/{TURN_RUN_ID}/events"
            "?afterSeq=4&tenantId=tenant-evil&requesterUserId=attacker",
            headers={"Last-Event-ID": f"{TURN_RUN_ID}:7"},
        )

        self.assertEqual(200, response.status_code, response.text)
        call = self.bridge.stream_monitor_conversation_turn_run_events.call_args
        self.assertEqual((CONVERSATION_ID, TURN_RUN_ID), call.args[:2])
        self.assertEqual(
            {
                "tenantId": "tenant-a",
                "requesterUserId": "admin-a",
                "afterSeq": 4,
            },
            call.args[2],
        )
        self.assertEqual(f"{TURN_RUN_ID}:7", call.kwargs["last_event_id"])
        self.assertTrue(response.headers["content-type"].startswith("text/event-stream"))
        self.assertEqual("no-cache, no-transform", response.headers["cache-control"])
        self.assertEqual("keep-alive", response.headers["connection"])
        self.assertEqual("no", response.headers["x-accel-buffering"])
        self.assertIn("event: turn.completed", response.text)

    def test_turn_run_routes_keep_monitor_permission_and_sse_cursor_limits(self) -> None:
        def deny_monitor_scope() -> DataScope:
            raise HTTPException(status_code=403, detail="forbidden")

        self.app.dependency_overrides[require_run_monitor_data_scope] = deny_monitor_scope
        start_endpoint = (
            f"/api/admin/run-observer/monitor/conversations/{CONVERSATION_ID}"
            "/turn-runs"
        )
        events_endpoint = f"{start_endpoint}/{TURN_RUN_ID}/events"
        denied_start = self.client.post(start_endpoint, json={"question": "检查"})
        denied_stream = self.client.get(events_endpoint)

        self.assertEqual(403, denied_start.status_code)
        self.assertEqual(403, denied_stream.status_code)
        self.bridge.start_monitor_conversation_turn_run.assert_not_awaited()
        self.bridge.stream_monitor_conversation_turn_run_events.assert_not_called()

        self.app.dependency_overrides[require_run_monitor_data_scope] = lambda: TENANT_SCOPE
        invalid_after = self.client.get(f"{events_endpoint}?afterSeq=-1")
        oversized_cursor = self.client.get(
            events_endpoint,
            headers={"Last-Event-ID": "9" * 513},
        )
        self.assertEqual(422, invalid_after.status_code)
        self.assertEqual(422, oversized_cursor.status_code)
        self.bridge.stream_monitor_conversation_turn_run_events.assert_not_called()

    def test_error_log_download_injects_scope_and_returns_hardened_attachment(self) -> None:
        response = self.client.get(
            "/api/admin/run-observer/monitor/users/user-jane/evidence-requests/"
            f"{EVIDENCE_REQUEST_ID}/error-log"
        )

        self.assertEqual(200, response.status_code, response.text)
        request_id, trusted_scope = (
            self.bridge.authorize_monitor_error_log_export.await_args.args
        )
        self.assertEqual(EVIDENCE_REQUEST_ID, request_id)
        self.assertEqual(
            {
                "tenantId": "tenant-a",
                "requesterUserId": "admin-a",
                "requesterName": "Admin A",
                "subjectUserId": "user-jane",
            },
            trusted_scope,
        )
        self.assertNotIn("source", trusted_scope)
        self.assertNotIn("levels", trusted_scope)
        self.assertNotIn("path", trusted_scope)
        self.assertEqual(self.error_log_export["content"].encode("utf-8"), response.content)
        self.assertEqual("text/plain; charset=utf-8", response.headers["content-type"])
        self.assertEqual(
            f'attachment; filename="{self.error_log_export["filename"]}"',
            response.headers["content-disposition"],
        )
        self.assertEqual("no-store", response.headers["cache-control"])
        self.assertEqual("nosniff", response.headers["x-content-type-options"])

    def test_log_file_download_allows_and_exposes_truncated_attachment(self) -> None:
        self.bridge.authorize_monitor_log_file_export.return_value = {
            "ok": True,
            "export": {**self.log_file_export, "truncated": True},
        }

        response = self.client.get(
            "/api/admin/run-observer/monitor/users/user-jane/evidence-requests/"
            f"{EVIDENCE_REQUEST_ID}/log-file"
        )

        self.assertEqual(200, response.status_code, response.text)
        self.assertEqual(self.log_file_export["content"].encode("utf-8"), response.content)
        self.assertEqual("true", response.headers["x-tos-log-truncated"])

    def test_error_log_download_accepts_exact_safe_automation_source(self) -> None:
        module_export = {
            **self.error_log_export,
            "sourceId": "automation.shipping-automation_2.invoice",
        }
        self.bridge.authorize_monitor_error_log_export.return_value = {
            "ok": True,
            "export": module_export,
        }

        response = self.client.get(
            "/api/admin/run-observer/monitor/users/user-jane/evidence-requests/"
            f"{EVIDENCE_REQUEST_ID}/error-log"
        )

        self.assertEqual(200, response.status_code, response.text)
        self.assertEqual(module_export["content"].encode("utf-8"), response.content)
        trusted_scope = self.bridge.authorize_monitor_error_log_export.await_args.args[1]
        self.assertNotIn("source", trusted_scope)
        self.assertNotIn("levels", trusted_scope)
        self.assertNotIn("path", trusted_scope)

    def test_error_log_download_rejects_browser_scope_and_source_controls(self) -> None:
        endpoint = (
            "/api/admin/run-observer/monitor/users/user-jane/evidence-requests/"
            f"{EVIDENCE_REQUEST_ID}/error-log"
        )
        response = self.client.get(
            endpoint
            + "?tenantId=tenant-evil&requesterUserId=attacker"
            "&source=secret.file&levels=info&path=C%3A%5Csecret.log"
        )

        self.assertEqual(400, response.status_code)
        self.assertNotIn("secret.log", response.text)
        self.bridge.authorize_monitor_error_log_export.assert_not_awaited()

    def test_error_log_download_uses_evidence_permission_and_hides_rejection_detail(self) -> None:
        endpoint = (
            "/api/admin/run-observer/monitor/users/user-jane/evidence-requests/"
            f"{EVIDENCE_REQUEST_ID}/error-log"
        )

        def deny_evidence_scope() -> DataScope:
            raise HTTPException(status_code=403, detail="permission denied")

        self.app.dependency_overrides[require_run_evidence_data_scope] = deny_evidence_scope
        denied = self.client.get(endpoint)
        self.assertEqual(403, denied.status_code)
        self.bridge.authorize_monitor_error_log_export.assert_not_awaited()

        self.app.dependency_overrides[require_run_evidence_data_scope] = lambda: EVIDENCE_SCOPE
        self.bridge.authorize_monitor_error_log_export.side_effect = HTTPException(
            status_code=403,
            detail="scope mismatch at C:/private/diagnostics.jsonl token-secret",
        )
        cross_subject = self.client.get(endpoint.replace("user-jane", "user-jason"))
        self.assertEqual(403, cross_subject.status_code)
        self.assertNotIn("private", cross_subject.text)
        self.assertNotIn("token-secret", cross_subject.text)
        forwarded = self.bridge.authorize_monitor_error_log_export.await_args.args[1]
        self.assertEqual("user-jason", forwarded["subjectUserId"])
        self.assertEqual("admin-a", forwarded["requesterUserId"])

    def test_error_log_download_rejects_invalid_safe_export_contract(self) -> None:
        endpoint = (
            "/api/admin/run-observer/monitor/users/user-jane/evidence-requests/"
            f"{EVIDENCE_REQUEST_ID}/error-log"
        )
        oversized_content = "x" * (2_097_152 + 1)
        invalid_exports = [
            {**self.error_log_export, "filename": "../private.log"},
            {**self.error_log_export, "content": "token-secret"},
            {
                **self.error_log_export,
                "content": oversized_content,
                "sha256": hashlib.sha256(oversized_content.encode("utf-8")).hexdigest(),
            },
            {**self.error_log_export, "sourceId": "private.source"},
            {**self.error_log_export, "sourceId": "automation.launcher"},
            {**self.error_log_export, "sourceId": "automation../private"},
            {**self.error_log_export, "sourceId": "automation.C:\\private"},
            {**self.error_log_export, "sourceId": "automation." + "x" * 97},
        ]
        for invalid_export in invalid_exports:
            with self.subTest(filename=invalid_export["filename"]):
                self.bridge.authorize_monitor_error_log_export.return_value = {
                    "ok": True,
                    "export": invalid_export,
                }
                response = self.client.get(endpoint)
                self.assertEqual(503, response.status_code)
                self.assertNotIn("token-secret", response.text)
                self.assertNotIn("private.source", response.text)

    def test_error_log_download_requires_canonical_request_uuid(self) -> None:
        endpoint_prefix = (
            "/api/admin/run-observer/monitor/users/user-jane/evidence-requests/"
        )
        invalid = self.client.get(endpoint_prefix + "not-a-request/error-log")
        noncanonical = self.client.get(
            endpoint_prefix + f"{EVIDENCE_REQUEST_ID.upper()}/error-log"
        )
        self.assertEqual(422, invalid.status_code)
        self.assertEqual(422, noncanonical.status_code)
        self.bridge.authorize_monitor_error_log_export.assert_not_awaited()

    def test_dynamic_log_file_download_injects_scope_and_returns_hardened_attachment(self) -> None:
        response = self.client.get(
            "/api/admin/run-observer/monitor/users/user-jane/evidence-requests/"
            f"{EVIDENCE_REQUEST_ID}/log-file"
        )

        self.assertEqual(200, response.status_code, response.text)
        request_id, trusted_scope = (
            self.bridge.authorize_monitor_log_file_export.await_args.args
        )
        self.assertEqual(EVIDENCE_REQUEST_ID, request_id)
        self.assertEqual(
            {
                "tenantId": "tenant-a",
                "requesterUserId": "admin-a",
                "requesterName": "Admin A",
                "subjectUserId": "user-jane",
            },
            trusted_scope,
        )
        for forbidden in ("source", "sourceId", "path", "size", "sizeBytes"):
            self.assertNotIn(forbidden, trusted_scope)
        self.assertEqual(self.log_file_export["content"].encode("utf-8"), response.content)
        self.assertEqual("text/plain; charset=utf-8", response.headers["content-type"])
        disposition = response.headers["content-disposition"]
        self.assertEqual(
            f'attachment; filename="{self.log_file_export["filename"]}"; '
            f"filename*=UTF-8''{self.log_file_export['filename']}",
            disposition,
        )
        self.assertNotIn("\r", disposition)
        self.assertNotIn("\n", disposition)
        self.assertEqual("no-store", response.headers["cache-control"])
        self.assertEqual("nosniff", response.headers["x-content-type-options"])
        self.assertEqual("false", response.headers["x-tos-log-truncated"])

    def test_log_file_download_rejects_browser_controls_and_hides_upstream_detail(self) -> None:
        endpoint = (
            "/api/admin/run-observer/monitor/users/user-jane/evidence-requests/"
            f"{EVIDENCE_REQUEST_ID}/log-file"
        )
        controlled = self.client.get(
            endpoint + "?source=automation.launcher&path=C%3A%5Cprivate.log&sizeBytes=1"
        )
        self.assertEqual(400, controlled.status_code)
        self.assertNotIn("private.log", controlled.text)
        self.bridge.authorize_monitor_log_file_export.assert_not_awaited()

        self.bridge.authorize_monitor_log_file_export.side_effect = HTTPException(
            status_code=403,
            detail="subject mismatch at C:/private/full.log token-secret",
        )
        denied = self.client.get(endpoint.replace("user-jane", "user-jason"))
        self.assertEqual(403, denied.status_code)
        self.assertNotIn("private", denied.text)
        self.assertNotIn("token-secret", denied.text)
        forwarded = self.bridge.authorize_monitor_log_file_export.await_args.args[1]
        self.assertEqual("user-jason", forwarded["subjectUserId"])

    def test_log_file_download_preserves_unicode_basename_with_ascii_header_fallback(self) -> None:
        unicode_export = {**self.log_file_export, "filename": "运行 日志.log"}
        self.bridge.authorize_monitor_log_file_export.return_value = {
            "ok": True,
            "export": unicode_export,
        }

        response = self.client.get(
            "/api/admin/run-observer/monitor/users/user-jane/evidence-requests/"
            f"{EVIDENCE_REQUEST_ID}/log-file"
        )

        self.assertEqual(200, response.status_code, response.text)
        disposition = response.headers["content-disposition"]
        self.assertIn('filename="tos-log.log"', disposition)
        self.assertIn("filename*=UTF-8''%E8%BF%90%E8%A1%8C%20%E6%97%A5%E5%BF%97.log", disposition)

    def test_log_file_download_uses_evidence_permission(self) -> None:
        endpoint = (
            "/api/admin/run-observer/monitor/users/user-jane/evidence-requests/"
            f"{EVIDENCE_REQUEST_ID}/log-file"
        )

        def deny_evidence_scope() -> DataScope:
            raise HTTPException(status_code=403, detail="permission denied")

        self.app.dependency_overrides[require_run_evidence_data_scope] = deny_evidence_scope
        denied = self.client.get(endpoint)
        self.assertEqual(403, denied.status_code)
        self.bridge.authorize_monitor_log_file_export.assert_not_awaited()

    def test_log_file_download_rejects_invalid_export_contract(self) -> None:
        endpoint = (
            "/api/admin/run-observer/monitor/users/user-jane/evidence-requests/"
            f"{EVIDENCE_REQUEST_ID}/log-file"
        )
        invalid_exports = [
            {**self.log_file_export, "filename": "../private.log"},
            {**self.log_file_export, "contentType": "application/octet-stream"},
            {**self.log_file_export, "lineCount": 1},
            {**self.log_file_export, "sizeBytes": self.log_file_export["sizeBytes"] + 1},
            {**self.log_file_export, "sha256": "0" * 64},
            {**self.log_file_export, "expiresAt": "2020-01-01T00:00:00Z"},
            {**self.log_file_export, "expiresAt": "not-a-date"},
            {**self.log_file_export, "sourceId": "private.source"},
            {**self.log_file_export, "sourceId": "electron.diagnostics"},
            {**self.log_file_export, "sourceId": "automation../private"},
            {**self.log_file_export, "sourceId": "automation." + "x" * 97},
            {**self.log_file_export, "requestId": "11111111-1111-1111-1111-111111111111"},
            {**self.log_file_export, "truncated": "true"},
            {**self.log_file_export, "redacted": False},
            {**self.log_file_export, "path": "C:/private/full.log"},
        ]
        for invalid_export in invalid_exports:
            with self.subTest(invalid_fields=set(invalid_export) - set(self.log_file_export)):
                self.bridge.authorize_monitor_log_file_export.return_value = {
                    "ok": True,
                    "export": invalid_export,
                }
                response = self.client.get(endpoint)
                self.assertEqual(503, response.status_code)
                self.assertNotIn("private", response.text)

    def test_zero_byte_dynamic_log_file_remains_downloadable(self) -> None:
        empty_export = {
            **self.log_file_export,
            "content": "",
            "lineCount": 0,
            "sizeBytes": 0,
            "sha256": hashlib.sha256(b"").hexdigest(),
        }
        self.bridge.authorize_monitor_log_file_export.return_value = {
            "ok": True,
            "export": empty_export,
        }

        response = self.client.get(
            "/api/admin/run-observer/monitor/users/user-jane/evidence-requests/"
            f"{EVIDENCE_REQUEST_ID}/log-file"
        )

        self.assertEqual(200, response.status_code, response.text)
        self.assertEqual(b"", response.content)
        self.assertEqual(
            f'attachment; filename="{empty_export["filename"]}"; '
            f"filename*=UTF-8''{empty_export['filename']}",
            response.headers["content-disposition"],
        )
        self.assertEqual("false", response.headers["x-tos-log-truncated"])

    def test_log_file_download_enforces_twenty_mib_utf8_limit(self) -> None:
        endpoint = (
            "/api/admin/run-observer/monitor/users/user-jane/evidence-requests/"
            f"{EVIDENCE_REQUEST_ID}/log-file"
        )
        oversized = "x" * (20 * 1024 * 1024 + 1)
        self.bridge.authorize_monitor_log_file_export.return_value = {
            "ok": True,
            "export": {
                **self.log_file_export,
                "content": oversized,
                "lineCount": 1,
                "sizeBytes": len(oversized),
                "sha256": hashlib.sha256(oversized.encode("utf-8")).hexdigest(),
            },
        }

        response = self.client.get(endpoint)

        self.assertEqual(503, response.status_code)
        self.assertLess(len(response.content), 1024)

    def test_log_file_download_requires_canonical_request_uuid(self) -> None:
        endpoint_prefix = (
            "/api/admin/run-observer/monitor/users/user-jane/evidence-requests/"
        )
        invalid = self.client.get(endpoint_prefix + "not-a-request/log-file")
        noncanonical = self.client.get(
            endpoint_prefix + f"{EVIDENCE_REQUEST_ID.upper()}/log-file"
        )
        self.assertEqual(422, invalid.status_code)
        self.assertEqual(422, noncanonical.status_code)
        self.bridge.authorize_monitor_log_file_export.assert_not_awaited()

    def test_archive_and_turn_history_use_trusted_requester_scope(self) -> None:
        archived = self.client.post(
            f"/api/admin/run-observer/monitor/conversations/{CONVERSATION_ID}:archive"
        )
        turns = self.client.get(
            f"/api/admin/run-observer/monitor/conversations/{CONVERSATION_ID}/turns"
        )
        self.assertEqual(200, archived.status_code, archived.text)
        self.assertEqual(200, turns.status_code, turns.text)
        archive_payload = self.bridge.archive_monitor_conversation.await_args.args[1]
        turns_query = self.bridge.list_monitor_conversation_turns.await_args.args[1]
        self.assertEqual("admin-a", archive_payload["requesterUserId"])
        self.assertEqual("admin-a", turns_query["requesterUserId"])

    def test_ask_rejects_untrusted_fields_naive_dates_and_invalid_ranges(self) -> None:
        endpoint = (
            f"/api/admin/run-observer/monitor/conversations/{CONVERSATION_ID}/turns:ask"
        )
        extra = self.client.post(
            endpoint,
            json={"question": "检查", "subjectUserId": "user-jason"},
        )
        forged_permission = self.client.post(
            endpoint,
            json={"question": "读取日志", "allowEvidence": True},
        )
        naive = self.client.post(
            endpoint,
            json={"question": "检查", "dateFrom": "2026-08-20T00:00:00"},
        )
        reversed_range = self.client.post(
            endpoint,
            json={
                "question": "检查",
                "dateFrom": "2026-08-28T00:00:00+08:00",
                "dateTo": "2026-08-27T00:00:00+08:00",
            },
        )
        self.assertEqual(422, extra.status_code)
        self.assertEqual(422, forged_permission.status_code)
        self.assertEqual(422, naive.status_code)
        self.assertEqual(422, reversed_range.status_code)
        self.bridge.ask_monitor_conversation.assert_not_awaited()

    def test_conversation_path_requires_a_real_uuid(self) -> None:
        response = self.client.get(
            "/api/admin/run-observer/monitor/conversations/"
            "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/turns"
        )
        self.assertEqual(422, response.status_code)
        self.bridge.list_monitor_conversation_turns.assert_not_awaited()


if __name__ == "__main__":
    unittest.main()
