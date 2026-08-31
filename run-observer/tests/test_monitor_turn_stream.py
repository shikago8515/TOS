from __future__ import annotations

import json
import tempfile
import time
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

from agent_runtime import AgentRuntime, ProviderRegistry, SQLiteRuntimeStore
from app.contracts import derive_run_identity
from app.durable_evidence import DurableEvidenceBroker, MemoryDurableEvidenceRepository
from app.global_monitor import GlobalMonitorService
from app.monitor_conversations import (
    MemoryMonitorConversationRepository,
    MonitorConversationService,
)
from app.monitor_turn_stream import (
    MonitorConversationTurnProvider,
    MonitorTurnRunNotFound,
    MonitorTurnRunService,
    encode_sse_event,
    parse_last_event_id,
    _safe_ask_result,
    _safe_error_log_export,
    _safe_log_files,
)
from app.store import MemoryEventStore


class _UnsafeConversationService:
    def ask(self, _conversation_id: str, *, event_sink=None, **_kwargs):
        event_sink(
            "tool.started",
            {
                "callId": "read-errors",
                "tool": "request_error_log",
                "summary": "读取报错日志",
                "rawLog": "RAW-HELPER-LOG-MUST-NOT-STREAM",
            },
        )
        event_sink(
            "tool.completed",
            {
                "callId": "read-errors",
                "tool": "request_error_log",
                "status": "succeeded",
                "evidenceRequest": {
                    "requestId": "request-a",
                    "status": "fulfilled",
                    "component": "electron.diagnostics",
                    "logScope": "errors_only",
                    "errorLogExport": {
                        "available": True,
                        "sourceId": "electron.diagnostics",
                        "format": "log",
                        "errorOnly": True,
                        "lineCount": 1,
                        "sha256": "b" * 64,
                        "expiresAt": "2026-08-30T12:00:00+00:00",
                        "downloadPath": "/must-not-stream",
                        "lines": ["RAW-HELPER-LOG-MUST-NOT-STREAM"],
                    },
                },
                "evidence": {
                    "lines": [{"message": "RAW-HELPER-LOG-MUST-NOT-STREAM"}]
                },
            },
        )
        return {
            "ok": True,
            "conversation": {
                "conversationId": "conversation-a",
                "status": "active",
                "turnCount": 2,
            },
            "userTurn": {"turnId": "user-turn-a", "role": "user"},
            "assistantTurn": {"turnId": "assistant-turn-a", "role": "assistant"},
            "answer": {
                "text": "已完成错误日志诊断。",
                "runs": [{"rawLog": "RAW-HELPER-LOG-MUST-NOT-STREAM"}],
                "rawLog": "RAW-HELPER-LOG-MUST-NOT-STREAM",
                "toolTrace": [{"tool": "request_error_log", "status": "succeeded"}],
                "evidenceRequest": {
                    "requestId": "request-a",
                    "status": "fulfilled",
                    "component": "electron.diagnostics",
                    "logScope": "errors_only",
                    "errorLogExport": {
                        "available": True,
                        "sourceId": "electron.diagnostics",
                        "format": "log",
                        "errorOnly": True,
                        "lineCount": 1,
                        "sha256": "b" * 64,
                        "expiresAt": "2026-08-30T12:00:00+00:00",
                        "downloadPath": "/must-not-stream",
                        "lines": ["RAW-HELPER-LOG-MUST-NOT-STREAM"],
                    },
                },
                "evidenceReferences": [
                    {
                        "sourceId": "electron.diagnostics",
                        "lineNumber": 7,
                        "level": "error",
                        "sha256": "a" * 64,
                    }
                ],
            },
        }


class _ModelEventConversationService:
    def ask(self, conversation_id: str, *, event_sink=None, **_kwargs):
        event_sink(
            "model.started",
            {
                "turnId": "user-turn-model",
                "phase": "routing",
                "provider": "deepseek",
                "model": "deepseek-v4-flash",
                "status": "running",
                "endpoint": "https://must-not-stream.invalid",
                "apiKey": "MUST-NOT-STREAM",
            },
        )
        event_sink(
            "model.completed",
            {
                "turnId": "user-turn-model",
                "phase": "routing",
                "provider": "deepseek",
                "model": "deepseek-v4-flash",
                "status": "succeeded",
                "durationMs": 321,
                "usage": {
                    "promptTokens": 9,
                    "completionTokens": 2,
                    "totalTokens": 11,
                    "raw": "MUST-NOT-STREAM",
                },
                "prompt": "MUST-NOT-STREAM",
            },
        )
        return {
            "ok": True,
            "conversation": {"conversationId": conversation_id, "status": "active"},
            "userTurn": {"turnId": "user-turn-model", "role": "user"},
            "assistantTurn": {"turnId": "assistant-turn-model", "role": "assistant"},
            "answer": {
                "text": "2",
                "dataSource": "monitor_assistant_conversation",
                "analysis": {
                    "provider": "deepseek",
                    "model": "deepseek-v4-flash",
                    "status": "succeeded",
                    "durationMs": 321,
                    "usage": {"totalTokens": 11, "raw": "MUST-NOT-STREAM"},
                    "endpoint": "https://must-not-stream.invalid",
                },
            },
        }


class MonitorTurnRunServiceTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp = tempfile.TemporaryDirectory()
        now = datetime.now(timezone.utc)
        store = MemoryEventStore()
        identity = derive_run_identity(
            source_system="tos",
            environment="test",
            instance_id="helper-a",
            run_id="run-a",
            tenant_id="tenant-a",
            owner_user_id="user-a",
        )
        store.save_run(
            {
                "canonicalRunKey": identity.canonical_run_key,
                "scopeKind": identity.scope_kind.value,
                "scopeId": identity.scope_id,
                "sourceSystem": "tos",
                "environment": "test",
                "instanceId": "helper-a",
                "deviceId": "device-a",
                "workspaceId": "workspace-a",
                "runId": "run-a",
                "attemptId": "attempt-a",
                "moduleId": "packing",
                "tenantId": "tenant-a",
                "ownerUserId": "user-a",
                "ownerName": "User A",
                "status": "failed",
                "sequence": 1,
                "outcomeCategory": "technical_failure",
                "message": "timeout",
                "errorFingerprint": "f" * 64,
                "startedAt": now - timedelta(minutes=2),
                "finishedAt": now,
                "lastEventAt": now,
            }
        )
        monitor = GlobalMonitorService(
            store,
            DurableEvidenceBroker(MemoryDurableEvidenceRepository()),
        )
        self.repository = MemoryMonitorConversationRepository()
        self.conversation_service = MonitorConversationService(self.repository, monitor)
        self.conversation = self.conversation_service.create(
            tenant_id="tenant-a",
            requester_user_id="admin-a",
            requester_name="Admin A",
            subject_user_id="user-a",
        )["conversation"]
        self.runtime, self.service = self._runtime_for(self.conversation_service)

    def tearDown(self) -> None:
        self.runtime.close(wait=True, cancel_pending=True)
        self.temp.cleanup()

    def _runtime_for(self, conversation_service):
        providers = ProviderRegistry()
        runtime = AgentRuntime(
            providers,
            SQLiteRuntimeStore(Path(self.temp.name) / f"trace-{time.time_ns()}.sqlite3"),
        )
        providers.register(
            MonitorConversationTurnProvider(
                conversation_service,
                runtime.store.append_event,
            )
        )
        runtime.start()
        return runtime, MonitorTurnRunService(runtime)

    def _wait_terminal(self, service: MonitorTurnRunService, turn_run_id: str):
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline:
            snapshot = service.snapshot(
                self.conversation["conversationId"],
                turn_run_id,
                tenant_id="tenant-a",
                requester_user_id="admin-a",
            )
            if snapshot["terminal"]:
                return snapshot
            time.sleep(0.01)
        self.fail("turn did not reach a terminal state")

    def test_turn_events_are_durable_ordered_and_replayable(self) -> None:
        started = self.service.start(
            self.conversation["conversationId"],
            tenant_id="tenant-a",
            requester_user_id="admin-a",
            requester_name="Admin A",
            question="最近有什么错误",
            workspace_id="workspace-a",
        )
        turn_run_id = started["turnRun"]["turnRunId"]
        snapshot = self._wait_terminal(self.service, turn_run_id)
        events = snapshot["events"]
        types = [item["type"] for item in events]

        self.assertEqual("turn.queued", types[0])
        self.assertEqual("turn.started", types[1])
        self.assertIn("tool.started", types)
        self.assertIn("tool.completed", types)
        self.assertEqual("assistant.completed", types[-2])
        self.assertEqual("turn.completed", types[-1])
        self.assertEqual(sorted({item["seq"] for item in events}), [item["seq"] for item in events])
        self.assertTrue(all(item["payload"] == item["data"] for item in events))
        self.assertTrue(all(item["createdAt"] == item["occurredAt"] for item in events))
        self.assertEqual(
            "user-a",
            events[-1]["payload"]["result"]["answer"]["subject"]["userId"],
        )

        replay_after = events[2]["seq"]
        replay = self.service.snapshot(
            self.conversation["conversationId"],
            turn_run_id,
            tenant_id="tenant-a",
            requester_user_id="admin-a",
            after_seq=replay_after,
        )
        self.assertTrue(replay["terminal"])
        self.assertTrue(all(item["seq"] > replay_after for item in replay["events"]))
        self.assertEqual("turn.completed", replay["events"][-1]["type"])

    def test_monitor_turn_uses_long_configurable_outer_budget(self) -> None:
        captured: list[float] = []
        original_submit = self.runtime.submit

        def capture_submit(task):
            captured.append(task.timeout_seconds)
            return original_submit(task)

        self.runtime.submit = capture_submit
        started = self.service.start(
            self.conversation["conversationId"],
            tenant_id="tenant-a",
            requester_user_id="admin-a",
            requester_name="Admin A",
            question="你好",
        )
        self.assertEqual([180.0], captured)
        self.assertGreater(captured[0], 45.0)
        self._wait_terminal(self.service, started["turnRun"]["turnRunId"])

        configured = MonitorTurnRunService(self.runtime, timeout_seconds=240.0)
        configured.start(
            self.conversation["conversationId"],
            tenant_id="tenant-a",
            requester_user_id="admin-a",
            requester_name="Admin A",
            question="你好",
        )
        self.assertEqual(240.0, captured[-1])

    def test_monitor_turn_rejects_non_positive_outer_budget(self) -> None:
        with self.assertRaisesRegex(
            ValueError, "monitor_turn_timeout_must_be_positive"
        ):
            MonitorTurnRunService(self.runtime, timeout_seconds=0)

    def test_task_lookup_is_exactly_scoped(self) -> None:
        started = self.service.start(
            self.conversation["conversationId"],
            tenant_id="tenant-a",
            requester_user_id="admin-a",
            requester_name="Admin A",
            question="你好",
        )
        turn_run_id = started["turnRun"]["turnRunId"]
        with self.assertRaises(MonitorTurnRunNotFound):
            self.service.snapshot(
                self.conversation["conversationId"],
                turn_run_id,
                tenant_id="tenant-a",
                requester_user_id="admin-b",
            )
        with self.assertRaises(MonitorTurnRunNotFound):
            self.service.snapshot(
                "00000000-0000-0000-0000-000000000000",
                turn_run_id,
                tenant_id="tenant-a",
                requester_user_id="admin-a",
            )

    def test_evidence_permission_failure_is_a_terminal_event(self) -> None:
        started = self.service.start(
            self.conversation["conversationId"],
            tenant_id="tenant-a",
            requester_user_id="admin-a",
            requester_name="Admin A",
            question="请获取本机日志",
            allow_evidence=False,
        )
        snapshot = self._wait_terminal(self.service, started["turnRun"]["turnRunId"])
        self.assertEqual("turn.failed", snapshot["events"][-1]["type"])
        self.assertEqual(
            "evidence_permission_required",
            snapshot["events"][-1]["payload"]["error"]["code"],
        )

    def test_runtime_terminal_event_hides_late_provider_completion(self) -> None:
        started = self.service.start(
            self.conversation["conversationId"],
            tenant_id="tenant-a",
            requester_user_id="admin-a",
            requester_name="Admin A",
            question="请获取本机日志",
            allow_evidence=False,
        )
        turn_run_id = started["turnRun"]["turnRunId"]
        terminal = self._wait_terminal(self.service, turn_run_id)
        self.assertEqual("turn.failed", terminal["events"][-1]["type"])

        record = self.runtime.store.get_task(turn_run_id)
        self.runtime.store.append_event(
            turn_run_id,
            str(record.get("trace_id") or ""),
            "assistant.completed",
            {
                "result": {
                    "ok": True,
                    "answer": {"text": "LATE-PROVIDER-COMPLETION-MUST-NOT-REPLAY"},
                }
            },
        )

        replay = self.service.snapshot(
            self.conversation["conversationId"],
            turn_run_id,
            tenant_id="tenant-a",
            requester_user_id="admin-a",
        )
        self.assertTrue(replay["terminal"])
        self.assertEqual("turn.failed", replay["events"][-1]["type"])
        self.assertEqual(
            0,
            sum(item["type"] == "assistant.completed" for item in replay["events"]),
        )
        self.assertNotIn(
            "LATE-PROVIDER-COMPLETION-MUST-NOT-REPLAY",
            json.dumps(replay, ensure_ascii=False),
        )

    def test_stream_projection_never_contains_original_helper_log_lines(self) -> None:
        unsafe_runtime, unsafe_service = self._runtime_for(_UnsafeConversationService())
        try:
            started = unsafe_service.start(
                "conversation-a",
                tenant_id="tenant-a",
                requester_user_id="admin-a",
                requester_name="Admin A",
                question="获取报错日志",
                allow_evidence=True,
            )
            deadline = time.monotonic() + 5
            while True:
                snapshot = unsafe_service.snapshot(
                    "conversation-a",
                    started["turnRun"]["turnRunId"],
                    tenant_id="tenant-a",
                    requester_user_id="admin-a",
                )
                if snapshot["terminal"] or time.monotonic() >= deadline:
                    break
                time.sleep(0.01)
            serialized = json.dumps(snapshot, ensure_ascii=False)
            self.assertNotIn("RAW-HELPER-LOG-MUST-NOT-STREAM", serialized)
            self.assertNotIn("downloadPath", serialized)
            self.assertNotIn("/must-not-stream", serialized)
            completed = next(
                item for item in snapshot["events"] if item["type"] == "assistant.completed"
            )
            self.assertEqual(
                "electron.diagnostics",
                completed["payload"]["evidenceRequest"]["component"],
            )
            self.assertEqual(
                {
                    "available": True,
                    "sourceId": "electron.diagnostics",
                    "format": "log",
                    "errorOnly": True,
                    "lineCount": 1,
                    "sha256": "b" * 64,
                    "expiresAt": "2026-08-30T12:00:00+00:00",
                },
                completed["payload"]["evidenceRequest"]["errorLogExport"],
            )
            self.assertIn("userTurn", completed["payload"]["result"])
            self.assertIn("assistantTurn", completed["payload"]["result"])
            self.assertIn("answer", completed["payload"]["result"])
        finally:
            unsafe_runtime.close(wait=True, cancel_pending=True)

    def test_model_lifecycle_stream_contains_only_safe_real_call_metadata(self) -> None:
        runtime, service = self._runtime_for(_ModelEventConversationService())
        try:
            started = service.start(
                "conversation-model",
                tenant_id="tenant-a",
                requester_user_id="admin-a",
                requester_name="Admin A",
                question="给我计算 1+1",
            )
            deadline = time.monotonic() + 5
            while True:
                snapshot = service.snapshot(
                    "conversation-model",
                    started["turnRun"]["turnRunId"],
                    tenant_id="tenant-a",
                    requester_user_id="admin-a",
                )
                if snapshot["terminal"] or time.monotonic() >= deadline:
                    break
                time.sleep(0.01)
            model_events = [
                item for item in snapshot["events"] if item["type"].startswith("model.")
            ]
            self.assertEqual(["model.started", "model.completed"], [item["type"] for item in model_events])
            completed = model_events[-1]["payload"]
            self.assertEqual("deepseek", completed["provider"])
            self.assertEqual("deepseek-v4-flash", completed["model"])
            self.assertEqual(321, completed["durationMs"])
            self.assertEqual({"promptTokens": 9, "completionTokens": 2, "totalTokens": 11}, completed["usage"])
            serialized = json.dumps(snapshot, ensure_ascii=False)
            self.assertNotIn("MUST-NOT-STREAM", serialized)
            self.assertNotIn("must-not-stream.invalid", serialized)
        finally:
            runtime.close(wait=True, cancel_pending=True)

    def test_last_event_id_and_sse_frame_contract(self) -> None:
        turn_run_id = "run-a"
        self.assertEqual(7, parse_last_event_id("run-a:7", turn_run_id=turn_run_id))
        self.assertEqual(0, parse_last_event_id("other:7", turn_run_id=turn_run_id))
        self.assertEqual(5, parse_last_event_id("5", turn_run_id=turn_run_id))
        frame = encode_sse_event(
            {
                "eventId": "run-a:7",
                "type": "tool.completed",
                "payload": {"callId": "read-errors"},
            }
        )
        self.assertIn("id: run-a:7\n", frame)
        self.assertIn("event: tool.completed\n", frame)
        self.assertIn('"payload":{"callId":"read-errors"}', frame)
        self.assertTrue(frame.endswith("\n\n"))

    def test_export_projection_accepts_only_exact_logical_source_ids(self) -> None:
        base = {
            "available": True,
            "format": "log",
            "errorOnly": True,
            "lineCount": 3,
            "sha256": "a" * 64,
            "expiresAt": "2026-08-30T12:00:00+00:00",
        }
        module_export = _safe_error_log_export(
            {**base, "sourceId": "automation.packing-list-auto-download"}
        )
        self.assertEqual(
            "automation.packing-list-auto-download", module_export["sourceId"]
        )
        unsafe_export = _safe_error_log_export(
            {**base, "sourceId": "automation../private.log"}
        )
        self.assertEqual("", unsafe_export["sourceId"])
        self.assertFalse(unsafe_export["available"])

    def test_complete_log_file_projection_keeps_manifest_and_drops_content(self) -> None:
        projected = _safe_log_files(
            [
                {
                    "requestId": "77777777-7777-4777-8777-777777777777",
                    "sourceId": "automation.launcher",
                    "status": "fulfilled",
                    "filename": "tos-launcher-77777777.log",
                    "content": "RAW-COMPLETE-LOG-MUST-NOT-STREAM",
                    "contentType": "text/plain; charset=utf-8",
                    "lineCount": 12,
                    "sizeBytes": 4096,
                    "sha256": "d" * 64,
                    "truncated": True,
                    "redacted": True,
                    "expiresAt": "2026-08-31T12:00:00+00:00",
                    "authorizePath": "/forged/path",
                },
                {
                    "requestId": "88888888-8888-4888-8888-888888888888",
                    "sourceId": "automation.unrelated",
                    "status": "fulfilled",
                    "content": "UNSAFE",
                },
                {
                    "requestId": "66666666-6666-4666-8666-666666666666",
                    "sourceId": "automation.local-cache",
                    "status": "fulfilled",
                    "filename": "tos-local-cache-66666666.log",
                    "contentType": "text/plain; charset=utf-8",
                    "lineCount": 0,
                    "sizeBytes": 0,
                    "sha256": (
                        "e3b0c44298fc1c149afbf4c8996fb924"
                        "27ae41e4649b934ca495991b7852b855"
                    ),
                    "truncated": False,
                    "redacted": True,
                    "expiresAt": "2026-08-31T12:00:00+00:00",
                },
            ]
        )
        self.assertEqual(2, len(projected))
        manifest = projected[0]
        self.assertNotIn("content", manifest)
        self.assertTrue(manifest["truncated"])
        self.assertNotIn("authorizePath", manifest)
        self.assertEqual("automation.local-cache", projected[1]["sourceId"])
        self.assertEqual(0, projected[1]["sizeBytes"])
        self.assertNotIn("/internal/", str(projected))
        self.assertNotIn("forged/path", str(projected))

    def test_pending_log_file_remains_pending_in_sse_projection(self) -> None:
        request_id = "99999999-9999-4999-8999-999999999999"
        projected = _safe_ask_result(
            {
                "ok": False,
                "answer": {
                    "text": "仍在等待小助手上传",
                    "evidenceRequest": {
                        "status": "pending",
                        "reason": "helper_timeout",
                    },
                    "logFiles": [
                        {
                            "requestId": request_id,
                            "sourceId": "automation.launcher",
                            "status": "pending",
                            "reason": "helper_timeout",
                            "filename": "must-not-be-ready.log",
                            "content": "MUST-NOT-STREAM",
                        }
                    ],
                },
            }
        )
        manifest = projected["answer"]["logFiles"][0]
        self.assertEqual("pending", manifest["status"])
        self.assertEqual(request_id, manifest["requestId"])
        self.assertEqual("", manifest["filename"])
        self.assertEqual("pending", projected["answer"]["evidenceRequest"]["status"])
        frame = encode_sse_event(
            {
                "eventId": "turn-pending:1",
                "type": "assistant.completed",
                "payload": {"result": projected},
            }
        )
        self.assertIn('"status":"pending"', frame)
        self.assertNotIn("MUST-NOT-STREAM", frame)


if __name__ == "__main__":
    unittest.main()
