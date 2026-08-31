from __future__ import annotations

import unittest
import threading
import hashlib
from datetime import datetime, timedelta, timezone

from app.contracts import derive_run_identity
from app.durable_evidence import DurableEvidenceBroker, MemoryDurableEvidenceRepository
from app.evidence_contracts import EvidenceResponseEnvelope, HelperRegistration
from app.global_monitor import GlobalMonitorPermissionError, GlobalMonitorService
from app.global_monitor import (
    GLOBAL_MONITOR_READ_CAPABILITY,
    register_global_monitor_tools,
    trusted_automation_error_source_id,
)
from app.store import MemoryEventStore
from agent_runtime import ToolGateway, ToolInvocationContext, ToolPermissionDenied, ToolRegistry


class GlobalMonitorServiceTests(unittest.TestCase):
    def setUp(self) -> None:
        self.store = MemoryEventStore()
        self.repository = MemoryDurableEvidenceRepository()
        self.broker = DurableEvidenceBroker(self.repository)
        self.service = GlobalMonitorService(self.store, self.broker)
        self.now = datetime.now(timezone.utc)
        self.run_key = self._save_run("tenant-a", "user-jane", "Jane", "failed")
        self._save_run("tenant-b", "user-jane", "Jane", "success")
        self.broker.register(
            HelperRegistration.model_validate(
                {
                    "source": {
                        "system": "tos",
                        "environment": "test",
                        "instanceId": "helper-tenant-a",
                        "deviceId": "device-a",
                    },
                    "scope": {
                        "tenantId": "tenant-a",
                        "ownerUserId": "user-jane",
                        "workspaceId": "workspace-a",
                    },
                    "logicalSources": [
                        {"sourceId": "module-a", "kind": "text", "component": "module-a"}
                    ],
                }
            )
        )

    def _save_run(self, tenant: str, user_id: str, name: str, status: str) -> str:
        instance = f"helper-{tenant}"
        run_id = f"run-{tenant}-{status}"
        identity = derive_run_identity(
            source_system="tos",
            environment="test",
            instance_id=instance,
            run_id=run_id,
            tenant_id=tenant,
            owner_user_id=user_id,
        )
        self.store.save_run(
            {
                "canonicalRunKey": identity.canonical_run_key,
                "scopeKind": identity.scope_kind.value,
                "scopeId": identity.scope_id,
                "sourceSystem": "tos",
                "environment": "test",
                "instanceId": instance,
                "deviceId": "device-a",
                "workspaceId": "workspace-a",
                "runId": run_id,
                "attemptId": "attempt-a",
                "moduleId": "module-a",
                "tenantId": tenant,
                "organizationId": "org-a",
                "ownerUserId": user_id,
                "ownerName": name,
                "status": status,
                "sequence": 2,
                "outcomeCategory": "technical_failure" if status == "failed" else "success",
                "message": "timeout" if status == "failed" else "done",
                "errorFingerprint": "f" * 64 if status == "failed" else "",
                "startedAt": self.now - timedelta(hours=1),
                "finishedAt": self.now,
                "lastEventAt": self.now,
            }
        )
        return identity.canonical_run_key

    def test_resolve_and_failure_aggregation_are_tenant_scoped(self) -> None:
        resolved = self.service.resolve_user(tenant_id="tenant-a", query="Jane")
        self.assertEqual(["user-jane"], [item["userId"] for item in resolved["items"]])
        failures = self.service.aggregate_user_failures(
            tenant_id="tenant-a", user_id="user-jane"
        )
        self.assertEqual(1, failures["totalRuns"])
        self.assertEqual(1, failures["failureRuns"])

    def test_cross_tenant_detail_is_denied(self) -> None:
        with self.assertRaisesRegex(GlobalMonitorPermissionError, "cross_tenant_run_denied"):
            self.service.get_run_detail(
                tenant_id="tenant-b", canonical_run_key=self.run_key
            )

    def test_evidence_request_is_bounded_audited_and_queueable(self) -> None:
        result = self.service.request_run_evidence(
            tenant_id="tenant-a",
            canonical_run_key=self.run_key,
            requester_user_id="admin-a",
            requester_name="Admin",
            purpose="investigate timeout",
            component="module-a",
            subject_user_id="user-jane",
            max_lines=5000,
            max_bytes=2_000_000,
        )
        self.assertEqual("queued", result["status"])
        request = self.repository.requests[result["requestId"]]
        self.assertEqual(500, request["publicRequest"]["maxLines"])
        self.assertEqual(262_144, request["publicRequest"]["maxBytes"])
        self.assertEqual("admin-a", self.repository.audits[-1]["requesterUserId"])
        self.assertEqual("user-jane", self.repository.audits[-1]["subjectUserId"])

    def test_bound_helper_catalogue_is_allowlisted_and_backend_alias_is_deduplicated(self) -> None:
        session_started_at = self.now - timedelta(minutes=20)
        self.broker.register(
            HelperRegistration.model_validate(
                {
                    "source": {
                        "system": "tos",
                        "environment": "test",
                        "instanceId": "helper-tenant-a",
                        "deviceId": "device-a",
                    },
                    "scope": {
                        "tenantId": "tenant-a",
                        "ownerUserId": "user-jane",
                        "workspaceId": "workspace-a",
                    },
                    "logicalSources": [
                        {
                            "sourceId": "helper.runtime",
                            "kind": "jsonl",
                            "component": "helper-runtime",
                        },
                        {
                            "sourceId": "electron.diagnostics",
                            "kind": "jsonl",
                            "component": "electron-main",
                        },
                        {
                            "sourceId": "electron.backend",
                            "kind": "text",
                            "component": "backend",
                        },
                        {
                            "sourceId": "tos.backend",
                            "kind": "text",
                            "component": "tms-backend",
                        },
                        {
                            "sourceId": "automation.launcher",
                            "kind": "text",
                            "component": "automation-launcher",
                        },
                        {
                            "sourceId": "automation.module-a",
                            "kind": "text",
                            "component": "module-a",
                        },
                        {
                            "sourceId": "automation.duplicate",
                            "kind": "text",
                            "component": "duplicate",
                        },
                        {
                            "sourceId": "automation.duplicate",
                            "kind": "text",
                            "component": "duplicate",
                        },
                        {
                            "sourceId": "private.secrets",
                            "kind": "text",
                            "component": "private.secrets",
                        },
                    ],
                    "bindingSession": {
                        "scopeMarker": "trusted-device-binding-v1",
                        "sessionId": "b" * 64,
                        "startedAt": session_started_at,
                    },
                }
            )
        )

        result = self.service.list_helper_log_sources(
            tenant_id="tenant-a",
            subject_user_id="user-jane",
            requested_device_id="device-a",
            requested_workspace_id="workspace-a",
        )
        items = {item["sourceId"]: item for item in result["items"]}
        self.assertEqual(
            {
                "helper.runtime",
                "electron.diagnostics",
                "electron.backend",
                "tos.backend",
                "automation.launcher",
                "automation.module-a",
            },
            set(items),
        )
        self.assertEqual("session_runtime", items["helper.runtime"]["readMode"])
        self.assertEqual("error_only", items["electron.backend"]["readMode"])
        self.assertEqual("alias", items["tos.backend"]["readMode"])
        self.assertEqual("electron.backend", items["tos.backend"]["skippedAliasOf"])
        self.assertNotIn("path", str(result).lower())

        queued_before = len(self.repository.requests)
        with self.assertRaisesRegex(ValueError, "helper_session_source_alias"):
            self.service.request_helper_session_evidence_and_wait(
                tenant_id="tenant-a",
                requester_user_id="admin-a",
                requester_name="Admin",
                subject_user_id="user-jane",
                purpose="must not duplicate backend evidence",
                requested_device_id="device-a",
                requested_workspace_id="workspace-a",
                component="tos.backend",
                wait_seconds=0,
            )
        self.assertEqual(queued_before, len(self.repository.requests))

    def test_legacy_fulfilled_empty_helper_response_is_not_successful_evidence(self) -> None:
        session_started_at = self.now - timedelta(minutes=20)
        self.broker.register(
            HelperRegistration.model_validate(
                {
                    "source": {
                        "system": "tos",
                        "environment": "test",
                        "instanceId": "helper-tenant-a",
                        "deviceId": "device-a",
                    },
                    "scope": {
                        "tenantId": "tenant-a",
                        "ownerUserId": "user-jane",
                        "workspaceId": "workspace-a",
                    },
                    "logicalSources": [
                        {
                            "sourceId": "helper.runtime",
                            "kind": "jsonl",
                            "component": "helper-runtime",
                        },
                        {
                            "sourceId": "electron.diagnostics",
                            "kind": "jsonl",
                            "component": "electron-main",
                        },
                    ],
                    "bindingSession": {
                        "scopeMarker": "trusted-device-binding-v1",
                        "sessionId": "c" * 64,
                        "startedAt": session_started_at,
                    },
                }
            )
        )
        helper_errors: list[Exception] = []

        def fulfill_empty_request() -> None:
            try:
                requests = self.broker.poll(
                    source_system="tos",
                    environment="test",
                    instance_id="helper-tenant-a",
                    tenant_id="tenant-a",
                    owner_user_id="user-jane",
                    device_id="device-a",
                    workspace_id="workspace-a",
                    wait_seconds=3.0,
                )
                self.assertEqual(1, len(requests))
                request = requests[0]
                self.broker.respond(
                    EvidenceResponseEnvelope.model_validate(
                        {
                            "source": {
                                "system": "tos",
                                "environment": "test",
                                "instanceId": "helper-tenant-a",
                                "deviceId": "device-a",
                            },
                            "scope": {
                                "tenantId": "tenant-a",
                                "ownerUserId": "user-jane",
                                "workspaceId": "workspace-a",
                            },
                            "response": {
                                "requestId": request["requestId"],
                                "leaseId": request["leaseId"],
                                "status": "fulfilled",
                                "returnedBytes": 0,
                                "evidence": {
                                    "source": {
                                        "sourceId": "electron.diagnostics",
                                        "kind": "jsonl",
                                        "component": "electron-main",
                                    },
                                    "lines": [],
                                },
                            },
                        }
                    )
                )
            except Exception as exc:  # pragma: no cover - asserted below
                helper_errors.append(exc)

        helper_thread = threading.Thread(target=fulfill_empty_request, daemon=True)
        helper_thread.start()
        result = self.service.request_helper_session_evidence_and_wait(
            tenant_id="tenant-a",
            requester_user_id="admin-a",
            requester_name="Admin",
            subject_user_id="user-jane",
            purpose="read diagnostics",
            requested_device_id="device-a",
            requested_workspace_id="workspace-a",
            component="electron.diagnostics",
        )
        helper_thread.join(timeout=3.0)

        self.assertFalse(helper_thread.is_alive())
        self.assertEqual([], helper_errors)
        self.assertFalse(result["ok"])
        self.assertEqual("unavailable", result["status"])
        self.assertEqual("no_matching_evidence", result["reason"])
        self.assertEqual([], result["evidence"]["lines"])
        self.assertEqual(
            "no_matching_evidence",
            result["sourceAvailability"]["emptyReason"],
        )

    def test_fixed_source_attachment_request_uses_server_limits_and_shared_batch(self) -> None:
        session_started_at = self.now - timedelta(minutes=10)
        self.broker.register(
            HelperRegistration.model_validate(
                {
                    "source": {
                        "system": "tos",
                        "environment": "test",
                        "instanceId": "helper-tenant-a",
                        "deviceId": "device-a",
                    },
                    "scope": {
                        "tenantId": "tenant-a",
                        "ownerUserId": "user-jane",
                        "workspaceId": "workspace-a",
                    },
                    "logicalSources": [
                        {
                            "sourceId": "helper.runtime",
                            "kind": "jsonl",
                            "component": "helper-runtime",
                        },
                        {
                            "sourceId": "automation.launcher",
                            "kind": "text",
                            "component": "automation-launcher",
                        },
                    ],
                    "bindingSession": {
                        "scopeMarker": "trusted-device-binding-v1",
                        "sessionId": "9" * 64,
                        "startedAt": session_started_at,
                    },
                }
            )
        )
        helper_errors: list[Exception] = []
        observed: dict = {}

        def fulfill_attachment() -> None:
            try:
                request = self.broker.poll(
                    source_system="tos",
                    environment="test",
                    instance_id="helper-tenant-a",
                    tenant_id="tenant-a",
                    owner_user_id="user-jane",
                    device_id="device-a",
                    workspace_id="workspace-a",
                    wait_seconds=3.0,
                )[0]
                observed.update(request)
                content = "launcher info\n"
                encoded = content.encode("utf-8")
                self.broker.respond(
                    EvidenceResponseEnvelope.model_validate(
                        {
                            "source": {
                                "system": "tos",
                                "environment": "test",
                                "instanceId": "helper-tenant-a",
                                "deviceId": "device-a",
                            },
                            "scope": {
                                "tenantId": "tenant-a",
                                "ownerUserId": "user-jane",
                                "workspaceId": "workspace-a",
                            },
                            "response": {
                                "requestId": request["requestId"],
                                "leaseId": request["leaseId"],
                                "status": "fulfilled",
                                "returnedBytes": len(encoded),
                                "evidence": {
                                    "source": {
                                        "sourceId": "automation.launcher",
                                        "kind": "text",
                                        "component": "automation-launcher",
                                    },
                                    "lines": [],
                                    "attachment": {
                                        "filename": "launcher.log",
                                        "content": content,
                                        "contentType": "text/plain; charset=utf-8",
                                        "lineCount": 1,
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
            except Exception as exc:  # pragma: no cover - asserted below
                helper_errors.append(exc)

        thread = threading.Thread(target=fulfill_attachment, daemon=True)
        thread.start()
        batch_id = "99999999-9999-4999-8999-999999999999"
        result = self.service.request_helper_session_evidence_and_wait(
            tenant_id="tenant-a",
            requester_user_id="admin-a",
            requester_name="Admin A",
            subject_user_id="user-jane",
            purpose="download fixed log file",
            requested_device_id="device-a",
            requested_workspace_id="workspace-a",
            component="automation.launcher",
            include_all_levels=True,
            include_attachment=True,
            investigation_id=batch_id,
        )
        thread.join(timeout=3.0)

        self.assertFalse(thread.is_alive())
        self.assertEqual([], helper_errors)
        self.assertTrue(result["ok"])
        self.assertEqual([], observed["levels"])
        self.assertEqual(
            {"format": "text", "maxBytes": 20 * 1024 * 1024},
            observed["attachment"],
        )
        request_row = self.repository.requests[observed["requestId"]]
        self.assertEqual(batch_id, request_row["investigationId"])
        self.assertEqual(20 * 1024 * 1024 + 131_072, request_row["maximumBytes"])
        self.assertEqual(131_072, observed["maxBytes"])
        self.assertIn("responseExpiresAt", result)

    def test_trusted_run_error_evidence_uses_exact_registered_module_source(self) -> None:
        session_started_at = self.now - timedelta(hours=2)
        self.broker.register(
            HelperRegistration.model_validate(
                {
                    "source": {
                        "system": "tos",
                        "environment": "test",
                        "instanceId": "helper-tenant-a",
                        "deviceId": "device-a",
                    },
                    "scope": {
                        "tenantId": "tenant-a",
                        "ownerUserId": "user-jane",
                        "workspaceId": "workspace-a",
                    },
                    "logicalSources": [
                        {
                            "sourceId": "helper.runtime",
                            "kind": "jsonl",
                            "component": "helper-runtime",
                        },
                        {
                            "sourceId": "automation.module-a",
                            "kind": "text",
                            "component": "module-a",
                        },
                    ],
                    "bindingSession": {
                        "scopeMarker": "trusted-device-binding-v1",
                        "sessionId": "a" * 64,
                        "startedAt": session_started_at,
                    },
                }
            )
        )
        observed_request: dict = {}
        helper_errors: list[Exception] = []

        def fulfill_request() -> None:
            try:
                requests = self.broker.poll(
                    source_system="tos",
                    environment="test",
                    instance_id="helper-tenant-a",
                    tenant_id="tenant-a",
                    owner_user_id="user-jane",
                    device_id="device-a",
                    workspace_id="workspace-a",
                    wait_seconds=3.0,
                )
                self.assertEqual(1, len(requests))
                observed_request.update(requests[0])
                self.broker.respond(
                    EvidenceResponseEnvelope.model_validate(
                        {
                            "source": {
                                "system": "tos",
                                "environment": "test",
                                "instanceId": "helper-tenant-a",
                                "deviceId": "device-a",
                            },
                            "scope": {
                                "tenantId": "tenant-a",
                                "ownerUserId": "user-jane",
                                "workspaceId": "workspace-a",
                            },
                            "response": {
                                "requestId": requests[0]["requestId"],
                                "leaseId": requests[0]["leaseId"],
                                "status": "fulfilled",
                                "returnedBytes": 64,
                                "evidence": {
                                    "source": {
                                        "sourceId": "automation.module-a",
                                        "kind": "text",
                                        "component": "module-a",
                                    },
                                    "lines": [
                                        {
                                            "lineNumber": 9,
                                            "level": "error",
                                            "message": "run-tenant-a-failed timeout",
                                            "sourceId": "automation.module-a",
                                        }
                                    ],
                                },
                            },
                        }
                    )
                )
            except Exception as exc:  # pragma: no cover - asserted below
                helper_errors.append(exc)

        helper_thread = threading.Thread(target=fulfill_request, daemon=True)
        helper_thread.start()
        result = self.service.request_trusted_run_error_evidence_and_wait(
            tenant_id="tenant-a",
            canonical_run_key=self.run_key,
            requester_user_id="admin-a",
            requester_name="Admin",
            subject_user_id="user-jane",
            purpose="read module errors",
            requested_device_id="device-a",
            requested_workspace_id="workspace-a",
        )
        helper_thread.join(timeout=3.0)

        self.assertFalse(helper_thread.is_alive())
        self.assertEqual([], helper_errors)
        self.assertEqual("fulfilled", result["status"])
        self.assertEqual("automation.module-a", result["sourceId"])
        self.assertEqual("automation.module-a", observed_request["component"])
        self.assertEqual(["error"], observed_request["levels"])
        self.assertEqual("run-tenant-a-failed", observed_request["runId"])
        self.assertEqual("attempt-a", observed_request["attemptId"])
        self.assertEqual("", observed_request["query"])
        self.assertNotIn("bindingSessionId", observed_request)
        self.assertNotIn("canonicalRunKey", observed_request)
        self.assertEqual(
            self.now - timedelta(hours=1, minutes=5),
            datetime.fromisoformat(
                observed_request["timeRange"]["start"].replace("Z", "+00:00")
            ),
        )
        self.assertEqual(
            self.now,
            datetime.fromisoformat(
                observed_request["timeRange"]["end"].replace("Z", "+00:00")
            ),
        )
        stored = self.repository.requests[result["requestId"]]
        self.assertEqual(self.run_key, stored["canonicalRunKey"])
        self.assertEqual("a" * 64, stored["bindingSessionId"])
        self.assertEqual(["error"], stored["levels"])

    def test_trusted_automation_source_derivation_rejects_paths(self) -> None:
        self.assertEqual(
            "automation.packing-list-auto-download",
            trusted_automation_error_source_id("packing-list-auto-download"),
        )
        for unsafe in ("../secrets", "C:\\logs\\private", "packing/list", "", "x" * 97):
            with self.subTest(unsafe=unsafe):
                with self.assertRaisesRegex(
                    ValueError, "trusted_run_module_source_invalid"
                ):
                    trusted_automation_error_source_id(unsafe)

    def test_global_assistant_resolves_user_and_returns_tool_grounded_summary(self) -> None:
        answer = self.service.answer_question(
            tenant_id="tenant-a",
            requester_user_id="admin-a",
            question="Jane 最近七天有什么错误",
        )["answer"]
        self.assertFalse(answer["requiresDisambiguation"])
        self.assertEqual("user-jane", answer["subject"]["userId"])
        self.assertEqual(1, answer["summary"]["failureRuns"])
        self.assertEqual(
            ["resolve_user", "aggregate_user_failures", "list_user_runs"],
            [item["tool"] for item in answer["toolTrace"]],
        )

    def test_read_capability_cannot_request_local_evidence(self) -> None:
        registry = ToolRegistry()
        register_global_monitor_tools(registry, self.service)
        gateway = ToolGateway(
            registry,
            frozenset({GLOBAL_MONITOR_READ_CAPABILITY}),
            lambda _event, _details: None,
            invocation_context=ToolInvocationContext(
                task_id="task-a",
                trace_id="trace-a",
                correlation_id="correlation-a",
                scope_id="tenant-a",
                metadata={"tenantId": "tenant-a", "requesterUserId": "admin-a"},
            ),
        )
        with self.assertRaises(ToolPermissionDenied):
            gateway.call(
                "request_run_evidence",
                {
                    "canonicalRunKey": self.run_key,
                    "userId": "user-jane",
                    "purpose": "investigate timeout",
                    "component": "module-a",
                },
            )


if __name__ == "__main__":
    unittest.main()
