from __future__ import annotations

import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from fastapi import FastAPI
from fastapi.testclient import TestClient


BACKEND_ROOT = Path(__file__).resolve().parents[1]
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from api import run_observer_api  # noqa: E402
from modules.run_observer_bridge.incident_codec import IncidentKey, encode_incident_id  # noqa: E402
from utils.request_identity import (  # noqa: E402
    DataScope,
    require_admin_data_scope,
    require_run_evidence_data_scope,
    require_run_monitor_data_scope,
)


TENANT_ID = "tenant-a"
OTHER_TENANT_ID = "tenant-b"
CODEC_SECRET = "source-investigation-incident-codec-secret"
TENANT_SCOPE = DataScope(
    tenant_id=TENANT_ID,
    user_id="admin-a",
    username="admin-a",
    permissions=("iam.user.manage",),
    visibility="tenant",
)
GLOBAL_SCOPE = DataScope(
    tenant_id=TENANT_ID,
    user_id="platform-admin",
    username="platform-admin",
    permissions=("iam.user.manage",),
    visibility="global",
)


def job(tenant_id: str = TENANT_ID) -> dict[str, object]:
    return {
        "jobId": "job-1",
        "sourceSystem": "tos",
        "environment": "production",
        "scopeKind": "tenant",
        "scopeId": tenant_id,
        "module": "shipping",
        "subjectRef": {
            "kind": "run",
            "runId": "run-1",
            "canonicalRunKey": "a" * 64,
            "analysisId": "analysis-1",
        },
        "cloudAnalysis": {"analysisId": "analysis-1", "summary": "selector failed"},
        "failureEvidence": {
            "errorType": "SelectorError",
            "message": "submit button not found",
            "normalizedStackSymbols": ["ShippingFlow.submit"],
            "failedStep": "Submit order",
            "fingerprint": "f" * 64,
            "correlationId": "run-1",
            "occurredAt": "2026-08-13T01:00:00Z",
            "diagnosticEvidence": ["error submit button not found"],
            "absolutePath": "must-not-pass",
        },
        "evidenceFiles": [{
            "fileId": "17",
            "fileName": "shipping-input.xlsx",
            "role": "source_excel",
            "contentType": "application/vnd.ms-excel",
            "size": 2048,
            "sha256": "b" * 64,
            "bucket": "must-not-pass",
        }],
        "status": "completed",
        "reviewStatus": "pending",
        "assignedAgentId": "agent-a",
        "result": {
            "summary": "selector no longer exists",
            "confidence": 0.8,
            "proposal": {"summary": "Update the selector", "approvalRequired": True},
            "sourceRefs": [{
                "repoAlias": "tos",
                "relativePath": "modules/shipping.py",
                "startLine": 12,
                "endLine": 15,
                "symbol": "run_shipping",
                "contentHash": "a" * 64,
                "absolutePath": "must-not-pass",
            }],
        },
        "createdAt": "2026-08-13T01:00:00Z",
        "updatedAt": "2026-08-13T01:01:00Z",
        "secret": "must-not-pass",
    }


class RunObserverSourceInvestigationApiTests(unittest.TestCase):
    def setUp(self) -> None:
        self.bridge = SimpleNamespace(
            internal_token=CODEC_SECRET,
            list_source_investigations=AsyncMock(),
            get_source_investigation=AsyncMock(),
            cancel_source_investigation=AsyncMock(),
            retry_source_investigation=AsyncMock(),
            get_run_by_key=AsyncMock(),
            get_incident=AsyncMock(),
            project_run_source_investigation=AsyncMock(),
            project_incident_source_investigation=AsyncMock(),
            review_source_investigation=AsyncMock(),
        )
        self.bridge_patch = patch.object(run_observer_api, "bridge", self.bridge)
        self.bridge_patch.start()
        self.app = FastAPI()
        self.app.include_router(run_observer_api.router, prefix="/api")
        self.app.dependency_overrides[require_admin_data_scope] = lambda: TENANT_SCOPE
        self.app.dependency_overrides[require_run_monitor_data_scope] = lambda: TENANT_SCOPE
        self.app.dependency_overrides[require_run_evidence_data_scope] = lambda: TENANT_SCOPE
        self.client = TestClient(self.app)

    def tearDown(self) -> None:
        self.client.close()
        self.bridge_patch.stop()

    def test_list_forces_tenant_scope_and_returns_safe_dto(self) -> None:
        self.bridge.list_source_investigations.return_value = {"items": [job()], "total": 1}
        response = self.client.get(
            f"/api/admin/run-observer/source-investigations?subjectKind=run&runId=run-1&canonicalRunKey={'a' * 64}"
        )
        self.assertEqual(200, response.status_code)
        query = self.bridge.list_source_investigations.await_args.args[0]
        self.assertEqual("tenant", query["scopeKind"])
        self.assertEqual(TENANT_ID, query["scopeId"])
        self.assertEqual("a" * 64, query["canonicalRunKey"])
        body = response.json()["items"][0]
        self.assertEqual("tos:modules/shipping.py".split(":"), [
            body["result"]["sourceRefs"][0]["repoAlias"],
            body["result"]["sourceRefs"][0]["relativePath"],
        ])
        self.assertNotIn("absolutePath", body["result"]["sourceRefs"][0])
        self.assertNotIn("secret", body)
        self.assertNotIn("scopeId", body)
        self.assertEqual("SelectorError", body["failureEvidence"]["errorType"])
        self.assertEqual(["error submit button not found"], body["failureEvidence"]["diagnosticEvidence"])
        self.assertEqual("shipping-input.xlsx", body["evidenceFiles"][0]["fileName"])
        self.assertNotIn("bucket", body["evidenceFiles"][0])
        self.assertEqual("pending", body["reviewStatus"])
        self.assertNotIn("absolutePath", body["failureEvidence"])

    def test_detail_and_mutations_reject_other_tenant(self) -> None:
        self.bridge.get_source_investigation.return_value = {"ok": True, "job": job(OTHER_TENANT_ID)}
        detail = self.client.get("/api/admin/run-observer/source-investigations/job-1")
        retry = self.client.post("/api/admin/run-observer/source-investigations/job-1/retry")
        self.assertEqual(404, detail.status_code)
        self.assertEqual(404, retry.status_code)
        self.bridge.retry_source_investigation.assert_not_awaited()

    def test_review_uses_authenticated_admin_and_only_records_decision(self) -> None:
        self.bridge.get_source_investigation.return_value = {"ok": True, "job": job()}
        reviewed = job()
        reviewed["reviewStatus"] = "approved_for_change"
        self.bridge.review_source_investigation.return_value = {"ok": True, "job": reviewed}

        response = self.client.post(
            "/api/admin/run-observer/source-investigations/job-1/review",
            json={"decision": "approve_change", "note": "verified"},
        )

        self.assertEqual(200, response.status_code, response.text)
        self.assertEqual("approved_for_change", response.json()["job"]["reviewStatus"])
        self.bridge.review_source_investigation.assert_awaited_once_with(
            "job-1",
            {
                "decision": "approve_change",
                "actorId": "admin-a",
                "actorName": "admin-a",
                "note": "verified",
            },
        )

    def test_detail_whitelists_progress_metadata(self) -> None:
        self.bridge.get_source_investigation.return_value = {
            "ok": True,
            "job": job(),
            "events": [{
                "eventId": "event-1",
                "sequence": 2,
                "type": "progress",
                "occurredAt": "2026-08-13T01:00:10Z",
                "details": {
                    "agentId": "agent-a",
                    "progress": {
                        "phase": "source-search",
                        "title": "Searching symbols",
                        "tool": "source.search",
                        "status": "running",
                        "query": "must-not-pass",
                    },
                    "localPath": "must-not-pass",
                },
            }],
        }
        response = self.client.get("/api/admin/run-observer/source-investigations/job-1")
        self.assertEqual(200, response.status_code)
        raw = response.text
        self.assertIn("source.search", raw)
        self.assertNotIn("must-not-pass", raw)
        self.assertNotIn("localPath", raw)
        self.assertNotIn("query", raw)

    def test_detail_preserves_read_only_review_and_separate_execution_audit(self) -> None:
        completed = job()
        completed["executionAuthorization"] = "approved_change"
        completed["reviewResult"] = {
            "resultMode": "review",
            "summary": "只读复核定位到提交按钮选择器。",
            "confidence": 0.91,
            "proposal": {"summary": "修正选择器", "approvalRequired": True},
            "sourceRefs": [{
                "repoAlias": "tos",
                "relativePath": "modules/shipping.py",
                "startLine": 12,
                "endLine": 15,
                "absolutePath": "must-not-pass",
            }],
        }
        completed["result"] = {
            "resultMode": "execution",
            "summary": "本机修改完成。",
            "confidence": 0.88,
            "proposal": {"summary": "执行结果", "approvalRequired": False},
            "sourceRefs": [{
                "repoAlias": "tos",
                "relativePath": "modules/shipping.py",
                "startLine": 1,
                "endLine": 40,
            }],
            "executedByLocalAgent": True,
            "executionStatus": "changed",
            "changeSummary": "仅修改审批文件清单中的 1 个文件。",
            "verificationSummary": "相关测试通过。",
            "verificationPassed": True,
        }
        self.bridge.get_source_investigation.return_value = {
            "ok": True,
            "job": completed,
            "events": [],
        }

        response = self.client.get("/api/admin/run-observer/source-investigations/job-1")

        self.assertEqual(200, response.status_code, response.text)
        body = response.json()["job"]
        self.assertEqual("review", body["reviewResult"]["resultMode"])
        self.assertEqual("execution", body["result"]["resultMode"])
        self.assertEqual("approved_change", body["executionAuthorization"])
        self.assertTrue(body["result"]["executedByLocalAgent"])
        self.assertTrue(body["result"]["verificationPassed"])
        self.assertNotIn("absolutePath", response.text)

    def test_global_run_filter_derives_trusted_scope_from_canonical_run(self) -> None:
        canonical_run_key = "a" * 64
        self.app.dependency_overrides[require_admin_data_scope] = lambda: GLOBAL_SCOPE
        self.app.dependency_overrides[require_run_monitor_data_scope] = lambda: GLOBAL_SCOPE
        self.app.dependency_overrides[require_run_evidence_data_scope] = lambda: GLOBAL_SCOPE
        self.bridge.get_run_by_key.return_value = {
            "ok": True,
            "run": {
                "canonicalRunKey": canonical_run_key,
                "sourceSystem": "tos",
                "environment": "production",
                "moduleId": "shipping",
                "runId": "run-1",
                "scopeKind": "tenant",
                "scopeId": OTHER_TENANT_ID,
                "tenantId": OTHER_TENANT_ID,
            },
        }
        self.bridge.list_source_investigations.return_value = {"items": [], "total": 0}

        response = self.client.get(
            "/api/admin/run-observer/source-investigations"
            f"?subjectKind=run&runId=untrusted&canonicalRunKey={canonical_run_key}"
        )

        self.assertEqual(200, response.status_code)
        query = self.bridge.list_source_investigations.await_args.args[0]
        self.assertEqual("run-1", query["runId"])
        self.assertEqual("tenant", query["scopeKind"])
        self.assertEqual(OTHER_TENANT_ID, query["scopeId"])

    def test_incident_filter_derives_scope_from_signed_incident_id(self) -> None:
        fingerprint = "b" * 64
        self.app.dependency_overrides[require_admin_data_scope] = lambda: GLOBAL_SCOPE
        self.app.dependency_overrides[require_run_monitor_data_scope] = lambda: GLOBAL_SCOPE
        self.app.dependency_overrides[require_run_evidence_data_scope] = lambda: GLOBAL_SCOPE
        key = IncidentKey(
            "tos backend", "production/cn", "tenant", OTHER_TENANT_ID, fingerprint
        )
        incident_id = encode_incident_id(key, CODEC_SECRET)
        self.bridge.get_incident.return_value = {
            "ok": True,
            "incident": {
                "sourceSystem": key.source_system,
                "environment": key.environment,
                "scopeKind": key.scope_kind,
                "scopeId": key.scope_id,
                "tenantId": OTHER_TENANT_ID,
                "fingerprint": fingerprint,
                "component": "identity",
            },
        }
        self.bridge.list_source_investigations.return_value = {"items": [], "total": 0}

        response = self.client.get(
            "/api/admin/run-observer/source-investigations"
            f"?subjectKind=incident&incidentId={incident_id}"
            "&sourceSystem=untrusted&environment=untrusted&module=untrusted"
            f"&fingerprint={'c' * 64}"
        )

        self.assertEqual(200, response.status_code)
        query = self.bridge.list_source_investigations.await_args.args[0]
        self.assertEqual(key.source_system, query["sourceSystem"])
        self.assertEqual(key.environment, query["environment"])
        self.assertEqual("identity", query["module"])
        self.assertEqual(key.scope_kind, query["scopeKind"])
        self.assertEqual(key.scope_id, query["scopeId"])
        self.assertEqual(fingerprint, query["fingerprint"])
        self.assertNotIn("incidentId", query)

    def test_manual_run_projection_derives_trusted_scope_from_canonical_key(self) -> None:
        canonical_run_key = "d" * 64
        self.bridge.get_run_by_key.return_value = {
            "ok": True,
            "run": {
                "canonicalRunKey": canonical_run_key,
                "sourceSystem": "tos",
                "environment": "production",
                "moduleId": "shipping",
                "runId": "run-1",
                "tenantId": TENANT_ID,
                "scopeKind": "tenant",
                "scopeId": TENANT_ID,
            },
        }
        self.bridge.project_run_source_investigation.return_value = {
            "ok": True,
            "created": True,
            "job": job(),
        }

        response = self.client.post(
            f"/api/admin/run-observer/source-investigations/project-run/{canonical_run_key}",
            json={"analysisId": "analysis-1"},
        )

        self.assertEqual(200, response.status_code, response.text)
        self.bridge.project_run_source_investigation.assert_awaited_once_with(
            canonical_run_key, "analysis-1"
        )

    def test_manual_incident_projection_uses_signed_incident_scope(self) -> None:
        fingerprint = "e" * 64
        key = IncidentKey("tos", "production", "tenant", TENANT_ID, fingerprint)
        incident_id = encode_incident_id(key, CODEC_SECRET)
        self.bridge.get_incident.return_value = {
            "ok": True,
            "incident": {
                "sourceSystem": key.source_system,
                "environment": key.environment,
                "scopeKind": key.scope_kind,
                "scopeId": key.scope_id,
                "tenantId": TENANT_ID,
                "fingerprint": fingerprint,
            },
        }
        self.bridge.project_incident_source_investigation.return_value = {
            "ok": True,
            "created": True,
            "job": job(),
        }

        response = self.client.post(
            "/api/admin/run-observer/source-investigations/"
            f"project-incident/{incident_id}",
            json={"analysisId": "analysis-1"},
        )

        self.assertEqual(200, response.status_code, response.text)
        self.bridge.project_incident_source_investigation.assert_awaited_once_with(
            source_system="tos",
            environment="production",
            scope_kind="tenant",
            scope_id=TENANT_ID,
            fingerprint=fingerprint,
            analysis_id="analysis-1",
        )


if __name__ == "__main__":
    unittest.main()
