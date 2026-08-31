from __future__ import annotations

import unittest
import inspect
import hashlib
from datetime import datetime, timedelta, timezone

from app.durable_evidence import (
    DurableEvidenceBroker,
    MemoryDurableEvidenceRepository,
    MySqlDurableEvidenceRepository,
)
from app.evidence_broker import EvidenceBrokerError
from app.evidence_contracts import (
    LOG_FILE_ATTACHMENT_MAX_BYTES,
    EvidenceRequestSpec,
    EvidenceResponseEnvelope,
    HelperRegistration,
)


def _registration(
    *,
    tenant: str = "tenant-a",
    owner: str = "user-a",
    device: str = "device-a",
    workspace: str = "workspace-a",
    instance: str = "helper-a",
    runtime_source: bool = False,
    diagnostics_source: bool = False,
    session_id: str = "",
    session_started_at: datetime | None = None,
) -> HelperRegistration:
    logical_sources = [
        {
            "sourceId": "automation.shipping",
            "kind": "text",
            "component": "shipping",
            "capabilities": ["search"],
        }
    ]
    if runtime_source:
        logical_sources.append(
            {
                "sourceId": "helper.runtime",
                "kind": "text",
                "component": "helper-runtime",
                "capabilities": ["search", "timeRange"],
            }
        )
    if diagnostics_source:
        logical_sources.append(
            {
                "sourceId": "electron.diagnostics",
                "kind": "jsonl",
                "component": "electron-main",
                "capabilities": ["search", "time-range", "level-filter"],
            }
        )
    return HelperRegistration.model_validate(
        {
            "source": {
                "system": "tos",
                "environment": "test",
                "instanceId": instance,
                "deviceId": device,
            },
            "scope": {
                "tenantId": tenant,
                "ownerUserId": owner,
                "workspaceId": workspace,
            },
            "helperVersion": "1.0.0",
            "logicalSources": logical_sources,
            "bindingSession": (
                {
                    "scopeMarker": "trusted-device-binding-v1",
                    "sessionId": session_id,
                    "startedAt": session_started_at,
                }
                if session_id
                else {}
            ),
        }
    )


def _request(
    *,
    owner: str = "user-a",
    device: str = "device-a",
    workspace: str = "workspace-a",
    component: str = "shipping",
    levels: list[str] | None = None,
    binding_session_id: str = "",
    started_at: datetime | None = None,
) -> EvidenceRequestSpec:
    return EvidenceRequestSpec.model_validate(
        {
            "sourceSystem": "tos",
            "environment": "test",
            "instanceId": "helper-a",
            "deviceId": device,
            "tenantId": "tenant-a",
            "ownerUserId": owner,
            "workspaceId": workspace,
            "runId": "run-a",
            "attemptId": "attempt-a",
            "bindingSessionId": binding_session_id,
            "component": component,
            "timeRange": {
                "start": started_at,
                "end": started_at + timedelta(hours=1) if started_at else None,
            },
            "levels": list(levels or []),
            "maxBytes": 8192,
            "investigationId": "investigation-a",
            "requesterUserId": "admin-a",
            "purpose": "investigate timeout",
        }
    )


def _response(
    request_id: str,
    lease_id: str,
    *,
    workspace: str = "workspace-a",
    source_id: str = "automation.shipping",
    component: str = "shipping",
    kind: str = "text",
    lines: list[dict[str, object]] | None = None,
) -> EvidenceResponseEnvelope:
    return EvidenceResponseEnvelope.model_validate(
        {
            "source": {
                "system": "tos",
                "environment": "test",
                "instanceId": "helper-a",
                "deviceId": "device-a",
            },
            "scope": {
                "tenantId": "tenant-a",
                "ownerUserId": "user-a",
                "workspaceId": workspace,
            },
            "response": {
                "requestId": request_id,
                "leaseId": lease_id,
                "status": "fulfilled",
                "returnedBytes": 128,
                "evidence": {
                    "source": {
                        "sourceId": source_id,
                        "kind": kind,
                        "component": component,
                    },
                    "lines": lines if lines is not None else [
                        {
                            "lineNumber": 1,
                            "level": "error",
                            "message": "timeout",
                            "sourceId": source_id,
                        }
                    ],
                },
            },
        }
    )


def _attachment_registration(
    started_at: datetime,
    *,
    source_id: str = "automation.launcher",
    component: str = "automation-launcher",
    attachment_capability: bool = False,
) -> HelperRegistration:
    capabilities = ["search"]
    if attachment_capability:
        capabilities.append("full-log-attachment")
    return HelperRegistration.model_validate(
        {
            "source": {
                "system": "tos",
                "environment": "test",
                "instanceId": "helper-a",
                "deviceId": "device-a",
            },
            "scope": {
                "tenantId": "tenant-a",
                "ownerUserId": "user-a",
                "workspaceId": "workspace-a",
            },
            "logicalSources": [
                {
                    "sourceId": source_id,
                    "kind": "text",
                    "component": component,
                    "capabilities": capabilities,
                }
            ],
            "bindingSession": {
                "scopeMarker": "trusted-device-binding-v1",
                "sessionId": "e" * 64,
                "startedAt": started_at,
            },
        }
    )


def _attachment_request(
    started_at: datetime,
    *,
    source_id: str = "automation.launcher",
) -> EvidenceRequestSpec:
    return EvidenceRequestSpec.model_validate(
        {
            "sourceSystem": "tos",
            "environment": "test",
            "instanceId": "helper-a",
            "deviceId": "device-a",
            "tenantId": "tenant-a",
            "ownerUserId": "user-a",
            "workspaceId": "workspace-a",
            "bindingSessionId": "e" * 64,
            "component": source_id,
            "timeRange": {
                "start": started_at,
                "end": started_at + timedelta(hours=1),
            },
            "maxBytes": 131_072,
            "maxLines": 200,
            "levels": [],
            "attachment": {
                "format": "text",
                "maxBytes": LOG_FILE_ATTACHMENT_MAX_BYTES,
            },
            "investigationId": "attachment-lease-test",
            "requesterUserId": "admin-a",
            "purpose": "download helper logs",
        }
    )


def _empty_attachment_response(
    request_id: str,
    lease_id: str,
    *,
    source_id: str = "automation.launcher",
    component: str = "automation-launcher",
) -> EvidenceResponseEnvelope:
    return EvidenceResponseEnvelope.model_validate(
        {
            "source": {
                "system": "tos",
                "environment": "test",
                "instanceId": "helper-a",
                "deviceId": "device-a",
            },
            "scope": {
                "tenantId": "tenant-a",
                "ownerUserId": "user-a",
                "workspaceId": "workspace-a",
            },
            "response": {
                "requestId": request_id,
                "leaseId": lease_id,
                "status": "fulfilled",
                "returnedBytes": 0,
                "evidence": {
                    "source": {
                        "sourceId": source_id,
                        "kind": "text",
                        "component": component,
                    },
                    "lines": [],
                    "attachment": {
                        "filename": "empty.log",
                        "content": "",
                        "contentType": "text/plain; charset=utf-8",
                        "lineCount": 0,
                        "sizeBytes": 0,
                        "sha256": hashlib.sha256(b"").hexdigest(),
                        "truncated": False,
                        "redacted": True,
                    },
                },
            },
        }
    )


class DurableEvidenceBrokerTests(unittest.TestCase):
    def setUp(self) -> None:
        self.epoch = [datetime(2026, 8, 29, tzinfo=timezone.utc).timestamp()]
        self.repository = MemoryDurableEvidenceRepository()

    def broker(self, **overrides: object) -> DurableEvidenceBroker:
        options = {
            "registration_ttl_seconds": 5,
            "lease_seconds": 3,
            "request_ttl_seconds": 60,
            "response_ttl_seconds": 60,
            "terminal_retention_seconds": 5,
            "registration_retention_seconds": 20,
            "clock": lambda: self.epoch[0],
        }
        options.update(overrides)
        return DurableEvidenceBroker(self.repository, **options)

    def completed_diagnostics_request(
        self,
        *,
        response_ttl_seconds: int = 60,
        levels: list[str] | None = None,
        lines: list[dict[str, object]] | None = None,
    ) -> tuple[DurableEvidenceBroker, str]:
        broker = self.broker(response_ttl_seconds=response_ttl_seconds)
        started_at = datetime.fromtimestamp(
            self.epoch[0], tz=timezone.utc
        ) - timedelta(hours=1)
        broker.register(
            _registration(
                diagnostics_source=True,
                session_id="d" * 64,
                session_started_at=started_at,
            )
        )
        request_id = broker.enqueue(
            _request(
                component="electron.diagnostics",
                levels=["error"] if levels is None else levels,
                binding_session_id="d" * 64,
                started_at=started_at,
            )
        )
        leased = broker.poll(
            source_system="tos",
            environment="test",
            instance_id="helper-a",
            device_id="device-a",
            tenant_id="tenant-a",
            owner_user_id="user-a",
            workspace_id="workspace-a",
            wait_seconds=0,
        )[0]
        broker.respond(
            _response(
                request_id,
                leased["leaseId"],
                source_id="electron.diagnostics",
                component="electron-main",
                kind="jsonl",
                lines=lines,
            )
        )
        return broker, request_id

    def completed_automation_request(
        self,
        *,
        levels: list[str] | None = None,
        lines: list[dict[str, object]] | None = None,
    ) -> tuple[DurableEvidenceBroker, str]:
        broker = self.broker()
        started_at = datetime.fromtimestamp(
            self.epoch[0], tz=timezone.utc
        ) - timedelta(hours=1)
        broker.register(
            _registration(
                session_id="a" * 64,
                session_started_at=started_at,
            )
        )
        request_id = broker.enqueue(
            _request(
                component="automation.shipping",
                levels=["error"] if levels is None else levels,
                binding_session_id="a" * 64,
                started_at=started_at,
            )
        )
        leased = broker.poll(
            source_system="tos",
            environment="test",
            instance_id="helper-a",
            device_id="device-a",
            tenant_id="tenant-a",
            owner_user_id="user-a",
            workspace_id="workspace-a",
            wait_seconds=0,
        )[0]
        broker.respond(
            _response(
                request_id,
                leased["leaseId"],
                source_id="automation.shipping",
                component="shipping",
                kind="text",
                lines=lines,
            )
        )
        return broker, request_id

    def test_binding_session_contract_requires_complete_aware_scope(self) -> None:
        with self.assertRaisesRegex(ValueError, "binding session"):
            HelperRegistration.model_validate(
                {
                    "source": {
                        "system": "tos",
                        "environment": "test",
                        "instanceId": "helper-a",
                    },
                    "bindingSession": {
                        "scopeMarker": "trusted-device-binding-v1",
                        "sessionId": "a" * 64,
                        "startedAt": "2026-08-29T00:00:00",
                    },
                }
            )

    def test_offline_request_is_delivered_after_helper_registers_again(self) -> None:
        broker = self.broker()
        broker.register(_registration())
        self.epoch[0] += 6
        request_id = broker.enqueue(_request())
        with self.assertRaisesRegex(EvidenceBrokerError, "helper_not_registered"):
            broker.poll(
                source_system="tos", environment="test", instance_id="helper-a",
                device_id="device-a", tenant_id="tenant-a", owner_user_id="user-a",
                workspace_id="workspace-a", wait_seconds=0,
            )
        broker.register(_registration())
        requests = broker.poll(
            source_system="tos", environment="test", instance_id="helper-a",
            device_id="device-a", tenant_id="tenant-a", owner_user_id="user-a",
            workspace_id="workspace-a", wait_seconds=0,
        )
        self.assertEqual(request_id, requests[0]["requestId"])

    def test_request_survives_broker_restart(self) -> None:
        first = self.broker()
        first.register(_registration())
        request_id = first.enqueue(_request())
        restarted = self.broker()
        leased = restarted.poll(
            source_system="tos", environment="test", instance_id="helper-a",
            device_id="device-a", tenant_id="tenant-a", owner_user_id="user-a",
            workspace_id="workspace-a", wait_seconds=0,
        )
        self.assertEqual(request_id, leased[0]["requestId"])

    def test_expired_lease_is_reclaimed_with_new_lease(self) -> None:
        broker = self.broker()
        broker.register(_registration())
        broker.enqueue(_request())
        first = broker.poll(
            source_system="tos", environment="test", instance_id="helper-a",
            device_id="device-a", tenant_id="tenant-a", owner_user_id="user-a",
            workspace_id="workspace-a", wait_seconds=0,
        )[0]
        self.epoch[0] += 4
        second = broker.poll(
            source_system="tos", environment="test", instance_id="helper-a",
            device_id="device-a", tenant_id="tenant-a", owner_user_id="user-a",
            workspace_id="workspace-a", wait_seconds=0,
        )[0]
        self.assertNotEqual(first["leaseId"], second["leaseId"])

    def test_expired_lease_cannot_complete_after_reclaim_boundary(self) -> None:
        broker = self.broker()
        broker.register(_registration())
        broker.enqueue(_request())
        first = broker.poll(
            source_system="tos", environment="test", instance_id="helper-a",
            device_id="device-a", tenant_id="tenant-a", owner_user_id="user-a",
            workspace_id="workspace-a", wait_seconds=0,
        )[0]
        self.epoch[0] += 4
        with self.assertRaisesRegex(EvidenceBrokerError, "response_lease_expired"):
            broker.respond(_response(first["requestId"], first["leaseId"]))
        second = broker.poll(
            source_system="tos", environment="test", instance_id="helper-a",
            device_id="device-a", tenant_id="tenant-a", owner_user_id="user-a",
            workspace_id="workspace-a", wait_seconds=0,
        )[0]
        self.assertTrue(
            broker.respond(_response(second["requestId"], second["leaseId"]))["accepted"]
        )

    def test_empty_lease_id_cannot_bypass_current_lease_generation(self) -> None:
        broker = self.broker()
        broker.register(_registration())
        request_id = broker.enqueue(_request())
        broker.poll(
            source_system="tos",
            environment="test",
            instance_id="helper-a",
            device_id="device-a",
            tenant_id="tenant-a",
            owner_user_id="user-a",
            workspace_id="workspace-a",
            wait_seconds=0,
        )
        with self.assertRaisesRegex(EvidenceBrokerError, "response_lease_mismatch"):
            broker.respond(_response(request_id, ""))

    def test_dynamic_attachment_requires_full_log_capability_in_broker(self) -> None:
        broker = self.broker()
        started_at = datetime.fromtimestamp(
            self.epoch[0], tz=timezone.utc
        ) - timedelta(minutes=5)
        broker.register(
            _attachment_registration(
                started_at,
                source_id="automation.local-cache",
                component="local-cache",
                attachment_capability=False,
            )
        )
        with self.assertRaisesRegex(
            EvidenceBrokerError, "attachment_source_not_allowed"
        ):
            broker.enqueue(
                _attachment_request(
                    started_at, source_id="automation.local-cache"
                )
            )

    def test_attachment_uses_long_lease_while_normal_request_stays_short(self) -> None:
        broker = self.broker(attachment_lease_seconds=10)
        started_at = datetime.fromtimestamp(
            self.epoch[0], tz=timezone.utc
        ) - timedelta(minutes=5)
        broker.register(_attachment_registration(started_at))
        request_id = broker.enqueue(_attachment_request(started_at))
        leased = broker.poll(
            source_system="tos",
            environment="test",
            instance_id="helper-a",
            device_id="device-a",
            tenant_id="tenant-a",
            owner_user_id="user-a",
            workspace_id="workspace-a",
            wait_seconds=0,
        )[0]
        self.epoch[0] += 4
        self.assertTrue(
            broker.respond(
                _empty_attachment_response(request_id, leased["leaseId"])
            )["accepted"]
        )

    def test_attachment_response_after_attachment_lease_is_rejected(self) -> None:
        broker = self.broker(attachment_lease_seconds=10)
        started_at = datetime.fromtimestamp(
            self.epoch[0], tz=timezone.utc
        ) - timedelta(minutes=5)
        broker.register(_attachment_registration(started_at))
        request_id = broker.enqueue(_attachment_request(started_at))
        leased = broker.poll(
            source_system="tos",
            environment="test",
            instance_id="helper-a",
            device_id="device-a",
            tenant_id="tenant-a",
            owner_user_id="user-a",
            workspace_id="workspace-a",
            wait_seconds=0,
        )[0]
        self.epoch[0] += 11
        with self.assertRaisesRegex(EvidenceBrokerError, "response_lease_expired"):
            broker.respond(
                _empty_attachment_response(request_id, leased["leaseId"])
            )

    def test_request_expiry_rejects_late_response(self) -> None:
        broker = self.broker(request_ttl_seconds=2)
        broker.register(_registration())
        broker.enqueue(_request())
        leased = broker.poll(
            source_system="tos", environment="test", instance_id="helper-a",
            device_id="device-a", tenant_id="tenant-a", owner_user_id="user-a",
            workspace_id="workspace-a", wait_seconds=0,
        )[0]
        self.epoch[0] += 3
        result = broker.respond(_response(leased["requestId"], leased["leaseId"]))
        self.assertFalse(result["accepted"])
        self.assertEqual("request_expired", result["reason"])
        now = datetime.fromtimestamp(self.epoch[0], tz=timezone.utc)
        terminal = self.repository.get_response(leased["requestId"], now=now)
        self.assertEqual("unavailable", terminal["status"])
        self.assertEqual("request_expired", terminal["reason"])

    def test_duplicate_response_is_idempotent(self) -> None:
        broker = self.broker()
        broker.register(_registration())
        broker.enqueue(_request())
        leased = broker.poll(
            source_system="tos", environment="test", instance_id="helper-a",
            device_id="device-a", tenant_id="tenant-a", owner_user_id="user-a",
            workspace_id="workspace-a", wait_seconds=0,
        )[0]
        envelope = _response(leased["requestId"], leased["leaseId"])
        self.assertTrue(broker.respond(envelope)["accepted"])
        duplicate = broker.respond(envelope)
        self.assertTrue(duplicate["accepted"])
        self.assertTrue(duplicate["duplicate"])

    def test_response_is_not_returned_after_response_ttl(self) -> None:
        broker = self.broker(
            response_ttl_seconds=2,
            terminal_retention_seconds=100,
        )
        broker.register(_registration())
        request_id = broker.enqueue(_request())
        leased = broker.poll(
            source_system="tos", environment="test", instance_id="helper-a",
            device_id="device-a", tenant_id="tenant-a", owner_user_id="user-a",
            workspace_id="workspace-a", wait_seconds=0,
        )[0]
        broker.respond(_response(request_id, leased["leaseId"]))
        now = datetime.fromtimestamp(self.epoch[0], tz=timezone.utc)
        self.assertIsNotNone(self.repository.get_response(request_id, now=now))

        self.epoch[0] += 3
        expired = datetime.fromtimestamp(self.epoch[0], tz=timezone.utc)
        self.assertIsNone(self.repository.get_response(request_id, now=expired))
        self.assertIsNone(self.repository.requests[request_id]["response"])
        self.assertEqual("", self.repository.requests[request_id]["responseSha256"])

    def test_cleanup_scrubs_expired_response_but_keeps_request_and_audit(self) -> None:
        broker = self.broker(
            response_ttl_seconds=2,
            terminal_retention_seconds=100,
        )
        broker.register(_registration())
        request_id = broker.enqueue(_request())
        leased = broker.poll(
            source_system="tos", environment="test", instance_id="helper-a",
            device_id="device-a", tenant_id="tenant-a", owner_user_id="user-a",
            workspace_id="workspace-a", wait_seconds=0,
        )[0]
        broker.respond(_response(request_id, leased["leaseId"]))
        audit_count = len(self.repository.audits)

        self.epoch[0] += 3
        deleted = broker.cleanup()
        self.assertEqual(1, deleted["responses"])
        self.assertEqual(0, deleted["requests"])
        self.assertIn(request_id, self.repository.requests)
        self.assertIsNone(self.repository.requests[request_id]["response"])
        self.assertEqual("", self.repository.requests[request_id]["responseSha256"])
        self.assertEqual(audit_count, len(self.repository.audits))

    def test_error_log_export_returns_only_safe_diagnostics_errors_and_audits(self) -> None:
        broker, request_id = self.completed_diagnostics_request(
            lines=[
                {
                    "lineNumber": 7,
                    "level": "info",
                    "message": "startup complete",
                    "sourceId": "electron.diagnostics",
                },
                {
                    "lineNumber": 8,
                    "level": "error",
                    "message": "task failed [redacted]\nforged-line",
                    "sourceId": "electron.diagnostics",
                },
            ]
        )

        exported = broker.authorize_error_log_export(
            request_id,
            tenant_id="tenant-a",
            requester_user_id="admin-a",
            requester_name="Admin A",
            subject_user_id="user-a",
        )

        self.assertEqual(request_id, exported["requestId"])
        self.assertEqual("user-a", exported["subjectUserId"])
        self.assertEqual("electron.diagnostics", exported["source"]["sourceId"])
        self.assertEqual("electron-main", exported["source"]["component"])
        self.assertEqual(1, exported["lineCount"])
        self.assertEqual("error", exported["lines"][0]["level"])
        self.assertEqual(
            "task failed [redacted]\\nforged-line",
            exported["lines"][0]["message"],
        )
        self.assertNotIn("localPath", str(exported))
        self.assertNotIn("startup complete", str(exported))
        self.assertEqual("error_log_exported", self.repository.audits[-1]["action"])
        self.assertEqual("delivered", self.repository.audits[-1]["outcome"])
        self.assertEqual(1, self.repository.audits[-1]["scope"]["lineCount"])
        self.assertNotIn("task failed", str(self.repository.audits[-1]))

    def test_error_log_export_allows_bound_exact_automation_module_source(self) -> None:
        broker, request_id = self.completed_automation_request(
            lines=[
                {
                    "lineNumber": 20,
                    "level": "info",
                    "message": "shipping started",
                    "sourceId": "automation.shipping",
                },
                {
                    "lineNumber": 21,
                    "level": "error",
                    "message": "download timeout",
                    "sourceId": "automation.shipping",
                },
            ]
        )

        exported = broker.authorize_error_log_export(
            request_id,
            tenant_id="tenant-a",
            requester_user_id="admin-a",
            requester_name="Admin A",
            subject_user_id="user-a",
        )

        self.assertEqual("automation.shipping", exported["source"]["sourceId"])
        self.assertEqual("shipping", exported["source"]["component"])
        self.assertEqual("text", exported["source"]["kind"])
        self.assertEqual(1, exported["lineCount"])
        self.assertEqual("download timeout", exported["lines"][0]["message"])
        self.assertEqual(
            "automation.shipping",
            self.repository.audits[-1]["scope"]["sourceId"],
        )

    def test_error_log_export_denies_unbound_or_inexact_automation_source(self) -> None:
        broker = self.broker()
        broker.register(_registration())
        request_id = broker.enqueue(
            _request(component="automation.shipping", levels=["error"])
        )
        leased = broker.poll(
            source_system="tos", environment="test", instance_id="helper-a",
            device_id="device-a", tenant_id="tenant-a", owner_user_id="user-a",
            workspace_id="workspace-a", wait_seconds=0,
        )[0]
        broker.respond(
            _response(
                request_id,
                leased["leaseId"],
                source_id="automation.shipping",
                component="shipping",
                kind="text",
            )
        )
        with self.assertRaisesRegex(
            EvidenceBrokerError, "evidence_export_binding_denied"
        ):
            broker.authorize_error_log_export(
                request_id,
                tenant_id="tenant-a",
                requester_user_id="admin-a",
                subject_user_id="user-a",
            )

        self.setUp()
        broker, request_id = self.completed_automation_request()
        self.repository.requests[request_id]["response"]["evidence"]["source"][
            "component"
        ] = "shipping-alias"
        # Re-sign only to prove source-contract validation is independent of
        # the integrity check ordering.
        from app.durable_evidence import _helper_response_sha256
        self.repository.requests[request_id]["responseSha256"] = (
            _helper_response_sha256(self.repository.requests[request_id]["response"])
        )
        with self.assertRaisesRegex(
            EvidenceBrokerError, "evidence_export_source_denied"
        ):
            broker.authorize_error_log_export(
                request_id,
                tenant_id="tenant-a",
                requester_user_id="admin-a",
                subject_user_id="user-a",
            )

    def test_bound_automation_request_requires_one_unique_exact_logical_source(self) -> None:
        broker = self.broker()
        started_at = datetime.fromtimestamp(
            self.epoch[0], tz=timezone.utc
        ) - timedelta(hours=1)
        registration = _registration(
            session_id="a" * 64,
            session_started_at=started_at,
        ).model_dump(mode="json")
        registration["logicalSources"].append(
            {
                "sourceId": "automation.shipping",
                "kind": "text",
                "component": "shipping",
                "capabilities": ["search"],
            }
        )
        broker.register(HelperRegistration.model_validate(registration))

        with self.assertRaisesRegex(EvidenceBrokerError, "helper_not_registered"):
            broker.enqueue(
                _request(
                    component="automation.shipping",
                    levels=["error"],
                    binding_session_id="a" * 64,
                    started_at=started_at,
                )
            )

    def test_error_log_export_requires_exact_tenant_requester_and_subject(self) -> None:
        broker, request_id = self.completed_diagnostics_request()
        invalid_scopes = [
            {
                "tenant_id": "tenant-b",
                "requester_user_id": "admin-a",
                "subject_user_id": "user-a",
            },
            {
                "tenant_id": "tenant-a",
                "requester_user_id": "admin-b",
                "subject_user_id": "user-a",
            },
            {
                "tenant_id": "tenant-a",
                "requester_user_id": "admin-a",
                "subject_user_id": "user-b",
            },
        ]
        for invalid in invalid_scopes:
            with self.subTest(**invalid), self.assertRaisesRegex(
                EvidenceBrokerError, "evidence_export_scope_mismatch"
            ):
                broker.authorize_error_log_export(
                    request_id,
                    requester_name="Other Admin",
                    **invalid,
                )
            denied = self.repository.audits[-1]
            self.assertEqual("error_log_export_denied", denied["action"])
            self.assertEqual("denied", denied["outcome"])
            self.assertEqual("evidence_export_scope_mismatch", denied["reason"])

    def test_error_log_export_rejects_expired_or_tampered_response(self) -> None:
        broker, request_id = self.completed_diagnostics_request(
            response_ttl_seconds=2
        )
        self.epoch[0] += 3
        with self.assertRaisesRegex(EvidenceBrokerError, "evidence_export_expired"):
            broker.authorize_error_log_export(
                request_id,
                tenant_id="tenant-a",
                requester_user_id="admin-a",
                subject_user_id="user-a",
            )
        self.assertIsNone(self.repository.requests[request_id]["response"])
        self.assertEqual("error_log_export_denied", self.repository.audits[-1]["action"])

        self.setUp()
        broker, request_id = self.completed_diagnostics_request()
        self.repository.requests[request_id]["response"]["evidence"]["lines"][0][
            "message"
        ] = "database-tampered"
        with self.assertRaisesRegex(
            EvidenceBrokerError, "evidence_export_integrity_mismatch"
        ):
            broker.authorize_error_log_export(
                request_id,
                tenant_id="tenant-a",
                requester_user_id="admin-a",
                subject_user_id="user-a",
            )
        self.assertEqual(
            "evidence_export_integrity_mismatch",
            self.repository.audits[-1]["reason"],
        )

    def test_error_log_export_requires_fulfilled_error_only_diagnostics_request(self) -> None:
        broker = self.broker()
        broker.register(_registration())
        request_id = broker.enqueue(_request())
        with self.assertRaisesRegex(
            EvidenceBrokerError, "evidence_export_not_fulfilled"
        ):
            broker.authorize_error_log_export(
                request_id,
                tenant_id="tenant-a",
                requester_user_id="admin-a",
                subject_user_id="user-a",
            )

        self.setUp()
        broker = self.broker()
        broker.register(_registration())
        request_id = broker.enqueue(_request(levels=["error"]))
        leased = broker.poll(
            source_system="tos", environment="test", instance_id="helper-a",
            device_id="device-a", tenant_id="tenant-a", owner_user_id="user-a",
            workspace_id="workspace-a", wait_seconds=0,
        )[0]
        broker.respond(_response(request_id, leased["leaseId"]))
        with self.assertRaisesRegex(
            EvidenceBrokerError, "evidence_export_source_denied"
        ):
            broker.authorize_error_log_export(
                request_id,
                tenant_id="tenant-a",
                requester_user_id="admin-a",
                subject_user_id="user-a",
            )

        self.setUp()
        broker, request_id = self.completed_diagnostics_request(levels=[])
        with self.assertRaisesRegex(
            EvidenceBrokerError, "evidence_export_levels_denied"
        ):
            broker.authorize_error_log_export(
                request_id,
                tenant_id="tenant-a",
                requester_user_id="admin-a",
                subject_user_id="user-a",
            )

    def test_error_log_export_rejects_noncanonical_request_id_before_repository(self) -> None:
        broker, request_id = self.completed_diagnostics_request()
        with self.assertRaisesRegex(
            EvidenceBrokerError, "evidence_export_request_id_invalid"
        ):
            broker.authorize_error_log_export(
                f" {request_id}",
                tenant_id="tenant-a",
                requester_user_id="admin-a",
                subject_user_id="user-a",
            )
        self.assertNotEqual("error_log_export_denied", self.repository.audits[-1]["action"])

    def test_cross_tenant_poll_is_denied(self) -> None:
        broker = self.broker()
        broker.register(_registration())
        broker.enqueue(_request())
        with self.assertRaisesRegex(EvidenceBrokerError, "helper_not_registered"):
            broker.poll(
                source_system="tos", environment="test", instance_id="helper-a",
                device_id="device-a", tenant_id="tenant-b", owner_user_id="user-a",
                workspace_id="workspace-a", wait_seconds=0,
            )

    def test_empty_registration_workspace_serves_same_bound_identity_workspace(self) -> None:
        broker = self.broker()
        broker.register(_registration(workspace=""))
        request_id = broker.enqueue(_request(workspace="workspace-a"))
        leased = broker.poll(
            source_system="tos",
            environment="test",
            instance_id="helper-a",
            device_id="device-a",
            tenant_id="tenant-a",
            owner_user_id="user-a",
            workspace_id="",
            wait_seconds=0,
        )
        self.assertEqual(request_id, leased[0]["requestId"])
        stored = self.repository.requests[request_id]
        self.assertEqual("workspace-a", stored["workspaceId"])
        self.assertEqual("", self.repository.registrations[stored["helperKey"]]["scope"]["workspaceId"])
        self.assertTrue(
            broker.respond(
                _response(request_id, leased[0]["leaseId"], workspace="")
            )["accepted"]
        )

    def test_empty_registration_workspace_never_crosses_owner_or_device(self) -> None:
        broker = self.broker()
        broker.register(_registration(workspace=""))
        with self.assertRaisesRegex(EvidenceBrokerError, "helper_not_registered"):
            broker.enqueue(_request(owner="user-b", workspace="workspace-a"))
        with self.assertRaisesRegex(EvidenceBrokerError, "helper_not_registered"):
            broker.enqueue(_request(device="device-b", workspace="workspace-a"))

    def test_nonempty_registration_workspace_requires_an_exact_match(self) -> None:
        broker = self.broker()
        broker.register(_registration(workspace="workspace-a"))
        with self.assertRaisesRegex(EvidenceBrokerError, "helper_not_registered"):
            broker.enqueue(_request(workspace="workspace-b"))

    def test_event_device_resolution_uses_only_the_active_owner_registration(self) -> None:
        broker = self.broker()
        broker.register(_registration(device="device-a"))

        trusted = {
            "source_system": "tos",
            "environment": "test",
            "instance_id": "helper-a",
            "tenant_id": "tenant-a",
            "owner_user_id": "user-a",
        }
        self.assertEqual(
            "device-a",
            broker.resolve_registered_device(**trusted),
        )
        self.assertEqual(
            "device-a",
            broker.resolve_registered_device(**trusted, requested_device_id="device-a"),
        )
        self.assertEqual(
            "",
            broker.resolve_registered_device(**trusted, requested_device_id="device-forged"),
        )
        self.assertEqual(
            "",
            broker.resolve_registered_device(
                **{**trusted, "owner_user_id": "user-b"},
                requested_device_id="device-a",
            ),
        )

    def test_event_device_resolution_declines_stale_multi_device_overlap(self) -> None:
        broker = self.broker()
        broker.register(_registration(device="device-a"))
        broker.register(_registration(device="device-b"))

        self.assertEqual(
            "",
            broker.resolve_registered_device(
                source_system="tos",
                environment="test",
                instance_id="helper-a",
                tenant_id="tenant-a",
                owner_user_id="user-a",
            ),
        )

    def test_helper_runtime_session_requires_exact_source_marker_and_unique_registration(self) -> None:
        broker = self.broker()
        started_at = datetime.fromtimestamp(self.epoch[0], tz=timezone.utc) - timedelta(hours=1)
        broker.register(
            _registration(
                runtime_source=True,
                session_id="a" * 64,
                session_started_at=started_at,
            )
        )
        resolved = broker.resolve_active_helper_runtime_session(
            tenant_id="tenant-a",
            owner_user_id="user-a",
            requested_device_id="device-a",
        )
        runtime_sources = [
            (item["sourceId"], item["component"])
            for registration in self.repository.registrations.values()
            for item in registration["logicalSources"]
            if item["component"] == "helper-runtime"
        ]
        self.assertEqual([("helper.runtime", "helper-runtime")], runtime_sources)
        self.assertEqual("a" * 64, resolved.session_id)
        self.assertEqual(started_at, resolved.started_at)

        ambiguous = self.broker()
        ambiguous.register(
            _registration(
                runtime_source=True,
                session_id="a" * 64,
                session_started_at=started_at,
            )
        )
        ambiguous.register(
            _registration(
                instance="helper-b",
                runtime_source=True,
                session_id="b" * 64,
                session_started_at=started_at,
            )
        )
        with self.assertRaisesRegex(EvidenceBrokerError, "helper_session_ambiguous"):
            ambiguous.resolve_active_helper_runtime_session(
                tenant_id="tenant-a", owner_user_id="user-a"
            )

    def test_helper_runtime_session_rejects_missing_marker_and_legacy_launcher_source(self) -> None:
        broker = self.broker()
        broker.register(_registration(runtime_source=True))
        with self.assertRaisesRegex(
            EvidenceBrokerError, "helper_binding_session_scope_missing"
        ):
            broker.resolve_active_helper_runtime_session(
                tenant_id="tenant-a", owner_user_id="user-a"
            )

        legacy_repository = MemoryDurableEvidenceRepository()
        legacy = DurableEvidenceBroker(
            legacy_repository,
            clock=lambda: self.epoch[0],
        )
        legacy.register(
            _registration(
                session_id="a" * 64,
                session_started_at=datetime.fromtimestamp(
                    self.epoch[0], tz=timezone.utc
                ),
            )
        )
        with self.assertRaisesRegex(
            EvidenceBrokerError, "helper_runtime_source_not_registered"
        ):
            legacy.resolve_active_helper_runtime_session(
                tenant_id="tenant-a", owner_user_id="user-a"
            )

    def test_binding_session_heartbeat_preserves_first_start_and_spec_cannot_cross_it(self) -> None:
        broker = self.broker()
        first_start = datetime.fromtimestamp(self.epoch[0], tz=timezone.utc) - timedelta(hours=2)
        broker.register(
            _registration(
                runtime_source=True,
                session_id="c" * 64,
                session_started_at=first_start,
            )
        )
        self.epoch[0] += 2
        broker.register(
            _registration(
                runtime_source=True,
                session_id="c" * 64,
                session_started_at=datetime.fromtimestamp(
                    self.epoch[0], tz=timezone.utc
                ),
            )
        )
        session = broker.resolve_active_helper_runtime_session(
            tenant_id="tenant-a", owner_user_id="user-a"
        )
        self.assertEqual(first_start, session.started_at)

        request = EvidenceRequestSpec.model_validate(
            {
                "sourceSystem": session.source_system,
                "environment": session.environment,
                "instanceId": session.instance_id,
                "deviceId": session.device_id,
                "tenantId": session.tenant_id,
                "ownerUserId": session.owner_user_id,
                "workspaceId": session.workspace_id,
                "bindingSessionId": session.session_id,
                "component": "helper-runtime",
                "timeRange": {
                    "start": first_start,
                    "end": datetime.fromtimestamp(self.epoch[0], tz=timezone.utc),
                },
                "maxBytes": 8192,
                "investigationId": "runtime-session",
                "requesterUserId": "admin-a",
                "purpose": "session diagnostics",
            }
        )
        broker.enqueue(request)
        polled = broker.poll(
            source_system=session.source_system,
            environment=session.environment,
            instance_id=session.instance_id,
            tenant_id=session.tenant_id,
            owner_user_id=session.owner_user_id,
            device_id=session.device_id,
            workspace_id=session.workspace_id,
            wait_seconds=0,
        )
        self.assertEqual("helper-runtime", polled[0]["component"])
        self.assertNotIn("bindingSessionId", polled[0])
        self.assertGreaterEqual(
            datetime.fromisoformat(polled[0]["timeRange"]["start"]),
            first_start,
        )

        before_session = request.model_copy(
            update={
                "timeRange": request.timeRange.model_copy(
                    update={"start": first_start - timedelta(seconds=1)}
                ),
                "investigationId": "runtime-before-session",
            }
        )
        with self.assertRaisesRegex(EvidenceBrokerError, "helper_not_registered"):
            broker.enqueue(before_session)

    def test_retention_removes_operational_rows_but_keeps_audit(self) -> None:
        broker = self.broker()
        broker.register(_registration())
        broker.enqueue(_request())
        leased = broker.poll(
            source_system="tos", environment="test", instance_id="helper-a",
            device_id="device-a", tenant_id="tenant-a", owner_user_id="user-a",
            workspace_id="workspace-a", wait_seconds=0,
        )[0]
        broker.respond(_response(leased["requestId"], leased["leaseId"]))
        audit_count = len(self.repository.audits)
        self.epoch[0] += 6
        deleted = broker.cleanup()
        self.assertEqual(1, deleted["requests"])
        self.assertEqual(audit_count, len(self.repository.audits))

    def test_complete_log_file_attachment_is_redacted_scoped_and_audited(self) -> None:
        broker = self.broker(investigation_budget_bytes=128 * 1024 * 1024)
        started_at = datetime.fromtimestamp(self.epoch[0], tz=timezone.utc) - timedelta(minutes=5)
        broker.register(
            HelperRegistration.model_validate(
                {
                    "source": {
                        "system": "tos",
                        "environment": "test",
                        "instanceId": "helper-a",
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
                        {
                            "sourceId": "automation.launcher",
                            "kind": "text",
                            "component": "automation-launcher",
                        },
                    ],
                    "bindingSession": {
                        "scopeMarker": "trusted-device-binding-v1",
                        "sessionId": "e" * 64,
                        "startedAt": started_at,
                    },
                }
            )
        )
        request_id = broker.enqueue(
            EvidenceRequestSpec.model_validate(
                {
                    "sourceSystem": "tos",
                    "environment": "test",
                    "instanceId": "helper-a",
                    "deviceId": "device-a",
                    "tenantId": "tenant-a",
                    "ownerUserId": "user-a",
                    "workspaceId": "workspace-a",
                    "bindingSessionId": "e" * 64,
                    "component": "automation.launcher",
                    "timeRange": {
                        "start": started_at,
                        "end": datetime.fromtimestamp(self.epoch[0], tz=timezone.utc),
                    },
                    "maxBytes": 131_072,
                    "maxLines": 200,
                    "levels": [],
                    "attachment": {
                        "format": "text",
                        "maxBytes": LOG_FILE_ATTACHMENT_MAX_BYTES,
                    },
                    "investigationId": "batch-four-log-files",
                    "requesterUserId": "admin-a",
                    "requesterName": "Admin A",
                    "purpose": "download fixed helper logs",
                }
            )
        )
        leased = broker.poll(
            source_system="tos",
            environment="test",
            instance_id="helper-a",
            device_id="device-a",
            tenant_id="tenant-a",
            owner_user_id="user-a",
            workspace_id="workspace-a",
            wait_seconds=0,
        )[0]
        self.assertEqual(
            {"format": "text", "maxBytes": LOG_FILE_ATTACHMENT_MAX_BYTES},
            leased["attachment"],
        )
        content = "info start\ntoken=super-secret-token\nobject_key=internal/path\n"
        encoded = content.encode("utf-8")
        broker.respond(
            EvidenceResponseEnvelope.model_validate(
                {
                    "source": {
                        "system": "tos",
                        "environment": "test",
                        "instanceId": "helper-a",
                        "deviceId": "device-a",
                    },
                    "scope": {
                        "tenantId": "tenant-a",
                        "ownerUserId": "user-a",
                        "workspaceId": "workspace-a",
                    },
                    "response": {
                        "requestId": request_id,
                        "leaseId": leased["leaseId"],
                        "status": "fulfilled",
                        "returnedBytes": len(encoded) + 4,
                        "evidence": {
                            "source": {
                                "sourceId": "automation.launcher",
                                "kind": "text",
                                "component": "automation-launcher",
                            },
                            "lines": [
                                {
                                    "lineNumber": 1,
                                    "level": "info",
                                    "message": "info start",
                                    "sourceId": "automation.launcher",
                                }
                            ],
                            "attachment": {
                                "filename": "launcher.log",
                                "content": content,
                                "contentType": "text/plain; charset=utf-8",
                                "lineCount": 3,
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
        with self.assertRaisesRegex(EvidenceBrokerError, "log_file_export_scope_mismatch"):
            broker.authorize_log_file_export(
                request_id,
                tenant_id="tenant-a",
                requester_user_id="admin-other",
                requester_name="Admin Other",
                subject_user_id="user-a",
            )
        exported = broker.authorize_log_file_export(
            request_id,
            tenant_id="tenant-a",
            requester_user_id="admin-a",
            requester_name="Admin A",
            subject_user_id="user-a",
        )
        self.assertNotIn("super-secret-token", exported["content"])
        self.assertNotIn("internal/path", exported["content"])
        self.assertTrue(exported["redacted"])
        self.assertEqual(len(exported["content"].encode("utf-8")), exported["sizeBytes"])
        self.assertEqual(
            hashlib.sha256(exported["content"].encode("utf-8")).hexdigest(),
            exported["sha256"],
        )
        self.assertIn(
            "log_file_exported",
            [item["action"] for item in self.repository.audits],
        )

    def test_mysql_repository_uses_transactional_reclaim_and_idempotent_hash(self) -> None:
        enqueue_source = inspect.getsource(MySqlDurableEvidenceRepository.enqueue)
        poll_source = inspect.getsource(MySqlDurableEvidenceRepository.poll)
        response_source = inspect.getsource(MySqlDurableEvidenceRepository.respond)
        export_source = inspect.getsource(
            MySqlDurableEvidenceRepository.authorize_error_log_export
        )
        log_file_export_source = inspect.getsource(
            MySqlDurableEvidenceRepository.authorize_log_file_export
        )
        cleanup_source = inspect.getsource(MySqlDurableEvidenceRepository.cleanup)
        get_response_source = inspect.getsource(MySqlDurableEvidenceRepository.get_response)
        self.assertIn("FOR UPDATE SKIP LOCKED", poll_source)
        self.assertIn('"_bindingSessionId": spec.bindingSessionId', enqueue_source)
        self.assertIn('public.pop("_bindingSessionId", None)', poll_source)
        self.assertIn("lease_expires_at<=", poll_source)
        self.assertIn("response_sha256", response_source)
        self.assertIn("FOR UPDATE", response_source)
        self.assertIn("request_id=%s FOR UPDATE", export_source)
        self.assertIn("tenant_id", export_source)
        self.assertIn("requester_user_id", export_source)
        self.assertIn("owner_user_id", export_source)
        self.assertIn("error_log_exported", export_source)
        self.assertIn("error_log_export_denied", export_source)
        self.assertIn("request_id=%s FOR UPDATE", log_file_export_source)
        self.assertIn("log_file_exported", log_file_export_source)
        self.assertIn("log_file_export_denied", log_file_export_source)
        self.assertIn("response_expires_at IS NULL OR response_expires_at>%s", get_response_source)
        self.assertIn("SET response_json=NULL", cleanup_source)
        self.assertIn("run_observer_evidence_access_audit", inspect.getsource(MySqlDurableEvidenceRepository._insert_audit))
        self.assertNotIn("run_observer_evidence_access_audit", cleanup_source)


if __name__ == "__main__":
    unittest.main()
