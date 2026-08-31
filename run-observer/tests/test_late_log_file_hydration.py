from __future__ import annotations

import hashlib
import json
import unittest
from datetime import datetime, timedelta, timezone

from app.durable_evidence import (
    LOG_FILE_EXPORT_SOURCE_IDS,
    DurableEvidenceBroker,
    LogFileExportScope,
    MemoryDurableEvidenceRepository,
    MySqlDurableEvidenceRepository,
    validated_log_file_export_filename,
)
from app.evidence_broker import EvidenceBrokerError
from app.evidence_contracts import EvidenceResponseEnvelope, HelperRegistration
from app.global_monitor import GlobalMonitorService
from app.monitor_conversations import (
    MemoryMonitorConversationRepository,
    MonitorConversationService,
)
from app.store import MemoryEventStore


_SOURCE_COMPONENTS = {
    "automation.launcher": "automation-launcher",
    "automation.dispatch-automation": "dispatch-automation",
    "automation.microsoft-login-n8n-demo": "microsoft-login-n8n-demo",
    "automation.shipping-automation-demo": "shipping-automation-demo",
}


class LateLogFileHydrationTests(unittest.TestCase):
    def setUp(self) -> None:
        self.broker = DurableEvidenceBroker(MemoryDurableEvidenceRepository())
        self.monitor = GlobalMonitorService(MemoryEventStore(), self.broker)
        self.conversations = MemoryMonitorConversationRepository()
        self.service = MonitorConversationService(self.conversations, self.monitor)
        self.broker.register(
            HelperRegistration.model_validate(
                {
                    "source": {
                        "system": "tos",
                        "environment": "test",
                        "instanceId": "helper-user-a",
                        "deviceId": "device-a",
                    },
                    "scope": {
                        "tenantId": "tenant-a",
                        "ownerUserId": "user-a",
                        "workspaceId": "workspace-a",
                    },
                    "logicalSources": [
                        {
                            "sourceId": "helper.runtime",
                            "kind": "jsonl",
                            "component": "helper-runtime",
                        },
                        *[
                            {
                                "sourceId": source_id,
                                "kind": "text",
                                "component": component,
                            }
                            for source_id, component in _SOURCE_COMPONENTS.items()
                        ],
                    ],
                    "bindingSession": {
                        "scopeMarker": "trusted-device-binding-v1",
                        "sessionId": "a" * 64,
                        "startedAt": datetime.now(timezone.utc)
                        - timedelta(minutes=5),
                    },
                }
            )
        )

    def test_pending_turn_hydrates_after_late_responses_without_content_leak(self) -> None:
        conversation = self.service.create(
            tenant_id="tenant-a",
            requester_user_id="admin-a",
            requester_name="Admin A",
            subject_user_id="user-a",
        )["conversation"]
        original_request = self.monitor.request_helper_session_evidence_and_wait

        def enqueue_without_wait(**arguments):
            return original_request(**{**arguments, "wait_seconds": 0.0})

        self.monitor.request_helper_session_evidence_and_wait = enqueue_without_wait
        result = self.service.ask(
            conversation["conversationId"],
            tenant_id="tenant-a",
            requester_user_id="admin-a",
            requester_name="Admin A",
            question="获取用户本机日志发给我",
            workspace_id="workspace-a",
            allow_evidence=True,
        )
        initial_files = result["answer"]["logFiles"]
        self.assertEqual(list(LOG_FILE_EXPORT_SOURCE_IDS), [item["sourceId"] for item in initial_files])
        self.assertTrue(all(item["status"] == "pending" for item in initial_files))

        requests = self.broker.poll(
            source_system="tos",
            environment="test",
            instance_id="helper-user-a",
            tenant_id="tenant-a",
            owner_user_id="user-a",
            device_id="device-a",
            workspace_id="workspace-a",
            wait_seconds=0.0,
            limit=20,
        )
        self.assertEqual(4, len(requests))
        private_marker = "PRIVATE_LATE_FULL_FILE_MARKER"
        for request in requests:
            source_id = request["component"]
            content = f"{source_id}\n{private_marker}\n"
            encoded = content.encode("utf-8")
            excerpt = f"{source_id} bounded excerpt"
            self.broker.respond(
                EvidenceResponseEnvelope.model_validate(
                    {
                        "source": {
                            "system": "tos",
                            "environment": "test",
                            "instanceId": "helper-user-a",
                            "deviceId": "device-a",
                        },
                        "scope": {
                            "tenantId": "tenant-a",
                            "ownerUserId": "user-a",
                            "workspaceId": "workspace-a",
                        },
                        "response": {
                            "requestId": request["requestId"],
                            "leaseId": request["leaseId"],
                            "status": "fulfilled",
                            "returnedBytes": len(encoded)
                            + len(excerpt.encode("utf-8")),
                            "evidence": {
                                "source": {
                                    "sourceId": source_id,
                                    "kind": "text",
                                    "component": _SOURCE_COMPONENTS[source_id],
                                },
                                "lines": [
                                    {
                                        "lineNumber": 1,
                                        "level": "info",
                                        "message": excerpt,
                                        "sourceId": source_id,
                                    }
                                ],
                                "attachment": {
                                    "filename": f"{_SOURCE_COMPONENTS[source_id]}.log",
                                    "content": content,
                                    "contentType": "text/plain; charset=utf-8",
                                    "lineCount": 2,
                                    "sizeBytes": len(encoded),
                                    "sha256": hashlib.sha256(encoded).hexdigest(),
                                    "truncated": False,
                                    "redacted": True,
                                },
                            },
                        },
                    }
                )
            )

        refreshed = self.service.turns(
            conversation["conversationId"],
            tenant_id="tenant-a",
            requester_user_id="admin-a",
        )
        assistant = next(
            item for item in reversed(refreshed["items"]) if item["role"] == "assistant"
        )
        files = assistant["metadata"]["answer"]["logFiles"]
        self.assertEqual(list(LOG_FILE_EXPORT_SOURCE_IDS), [item["sourceId"] for item in files])
        self.assertTrue(all(item["status"] == "fulfilled" for item in files))
        self.assertTrue(all(item["sizeBytes"] > 0 for item in files))
        self.assertEqual(
            [f"{_SOURCE_COMPONENTS[item['sourceId']]}.log" for item in files],
            [item["filename"] for item in files],
        )
        self.assertNotIn(private_marker, str(refreshed))
        self.assertTrue(all("content" not in item for item in files))

        with self.assertRaises(EvidenceBrokerError):
            self.broker.get_log_file_export_manifest(
                files[0]["requestId"],
                tenant_id="tenant-a",
                requester_user_id="admin-other",
                requester_name="Other",
                subject_user_id="user-a",
            )

    def test_dynamic_source_keeps_original_unicode_basename_bound_to_hash(self) -> None:
        filename = "运行 日志.log"
        source_id = (
            "automation.local-log-"
            + hashlib.sha256(filename.encode("utf-8")).hexdigest()
        )
        self.assertEqual(
            filename,
            validated_log_file_export_filename(filename, source_id=source_id),
        )
        with self.assertRaises(EvidenceBrokerError):
            validated_log_file_export_filename("其他日志.log", source_id=source_id)

    def test_mysql_manifest_select_excludes_attachment_content(self) -> None:
        request_id = "11111111-1111-4111-8111-111111111111"
        statements: list[str] = []
        now = datetime.now(timezone.utc)
        pending_row = {
            "request_id": request_id,
            "tenant_id": "tenant-a",
            "owner_user_id": "user-a",
            "device_id": "device-a",
            "workspace_id": "workspace-a",
            "canonical_run_key": "",
            "run_id": "",
            "attempt_id": "",
            "component_name": "automation.launcher",
            "investigation_id": "investigation-a",
            "requester_user_id": "admin-a",
            "requester_name": "Admin A",
            "purpose": "late manifest test",
            "request_json": json.dumps(
                {
                    "requestId": request_id,
                    "component": "automation.launcher",
                    "levels": [],
                    "attachment": {
                        "format": "text",
                        "maxBytes": 20 * 1024 * 1024,
                    },
                    "_bindingSessionId": "a" * 64,
                }
            ),
            "status": "leased",
            "response_sha256": "",
            "responded_at": None,
            "response_expires_at": None,
            "response_reason": None,
        }

        class Cursor:
            def execute(self, statement, parameters=()):
                del parameters
                statements.append(str(statement))

            def fetchall(self):
                return []

            def fetchone(self):
                return pending_row

            def __enter__(self):
                return self

            def __exit__(self, *_):
                return False

        class Connection:
            def cursor(self):
                return Cursor()

            def commit(self):
                return None

            def __enter__(self):
                return self

            def __exit__(self, *_):
                return False

        class Pool:
            def acquire(self):
                return Connection()

        repository = object.__new__(MySqlDurableEvidenceRepository)
        repository._pool = Pool()
        manifest = repository.get_log_file_export_manifest(
            LogFileExportScope(
                request_id=request_id,
                tenant_id="tenant-a",
                requester_user_id="admin-a",
                requester_name="Admin A",
                subject_user_id="user-a",
            ),
            now=now,
        )

        manifest_select = next(
            statement for statement in statements if "JSON_EXTRACT" in statement
        )
        self.assertNotIn("SELECT response_json", manifest_select)
        self.assertNotIn("$.evidence.attachment.content')", manifest_select)
        self.assertNotIn("$.evidence.attachment.content\"", manifest_select)
        self.assertIn("$.evidence.attachment.sizeBytes", manifest_select)
        self.assertEqual("pending", manifest["status"])


if __name__ == "__main__":
    unittest.main()
