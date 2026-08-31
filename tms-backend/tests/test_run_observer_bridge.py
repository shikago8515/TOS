from __future__ import annotations

import asyncio
import json
import os
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

import httpx
from fastapi import HTTPException


BACKEND_ROOT = Path(__file__).resolve().parents[1]
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from modules.run_observer_bridge.client import RunObserverBridgeClient  # noqa: E402


class RunObserverBridgeClientTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self) -> None:
        self.environment = patch.dict(
            os.environ,
            {
                "RUN_OBSERVER_URL": "http://observer.internal:8090",
                "RUN_OBSERVER_INGEST_TOKEN": "ingest-test-token",
                "RUN_OBSERVER_INTERNAL_TOKEN": "internal-test-token",
                "RUN_OBSERVER_SOURCE_AGENT_TOKEN": "source-agent-test-token",
            },
            clear=False,
        )
        self.environment.start()
        self.client = RunObserverBridgeClient()

    async def asyncTearDown(self) -> None:
        await self.client.close()
        self.environment.stop()

    async def test_many_admin_requests_share_one_bounded_http_client(self) -> None:
        requests: list[httpx.Request] = []

        def handler(request: httpx.Request) -> httpx.Response:
            requests.append(request)
            return httpx.Response(200, json={"items": [], "total": 0})

        self.client._client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
        results = await asyncio.gather(
            *(self.client.list_runs({"page": index + 1}) for index in range(80))
        )

        self.assertEqual(len(results), 80)
        self.assertEqual(len(requests), 80)
        self.assertTrue(
            all(request.headers["authorization"] == "Bearer internal-test-token" for request in requests)
        )
        self.assertTrue(all(request.url.path == "/internal/v1/runs" for request in requests))

    async def test_internal_client_ignores_desktop_proxy_environment(self) -> None:
        client = await self.client._get_client()

        self.assertFalse(getattr(client, "_trust_env", True))

    async def test_stream_connection_failure_yields_reconnect_frame_without_raising(self) -> None:
        def handler(request: httpx.Request) -> httpx.Response:
            raise httpx.ConnectError("observer offline", request=request)

        self.client._client = httpx.AsyncClient(transport=httpx.MockTransport(handler))

        chunks = [chunk async for chunk in self.client.stream({"sourceSystem": "tos"})]

        self.assertEqual(len(chunks), 1)
        self.assertIn(b"retry: 5000", chunks[0])
        self.assertIn(b"event: observer.unavailable", chunks[0])
        self.assertNotIn(b"observer offline", chunks[0])

    async def test_monitor_turn_run_uses_internal_path_and_stream_cursor_headers(self) -> None:
        requests: list[httpx.Request] = []

        def handler(request: httpx.Request) -> httpx.Response:
            requests.append(request)
            if request.method == "POST":
                return httpx.Response(
                    202,
                    json={
                        "ok": True,
                        "turnRun": {
                            "turnRunId": "turn-run-1",
                            "conversationId": "conversation/1",
                            "status": "queued",
                        },
                    },
                )
            return httpx.Response(
                200,
                headers={"Content-Type": "text/event-stream; charset=utf-8"},
                content=(
                    b"id: turn-run-1:8\n"
                    b"event: turn.completed\n"
                    b'data: {"type":"turn.completed"}\n\n'
                ),
            )

        self.client._client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
        payload = {
            "tenantId": "tenant-a",
            "requesterUserId": "admin-a",
            "question": "检查失败原因",
        }
        result = await self.client.start_monitor_conversation_turn_run(
            "conversation/1", payload
        )
        chunks = [
            chunk
            async for chunk in self.client.stream_monitor_conversation_turn_run_events(
                "conversation/1",
                "turn run/1",
                {
                    "tenantId": "tenant-a",
                    "requesterUserId": "admin-a",
                    "afterSeq": 4,
                },
                last_event_id="turn-run-1:7",
            )
        ]

        self.assertEqual("queued", result["turnRun"]["status"])
        self.assertEqual(
            "/internal/v1/monitor/conversations/conversation%2F1/turn-runs",
            requests[0].url.raw_path.decode("ascii"),
        )
        self.assertEqual(
            "/internal/v1/monitor/conversations/conversation%2F1/"
            "turn-runs/turn%20run%2F1/events",
            requests[1].url.raw_path.decode("ascii").split("?", 1)[0],
        )
        self.assertEqual("tenant-a", requests[1].url.params["tenantId"])
        self.assertEqual("admin-a", requests[1].url.params["requesterUserId"])
        self.assertEqual("4", requests[1].url.params["afterSeq"])
        self.assertEqual("turn-run-1:7", requests[1].headers["last-event-id"])
        self.assertEqual("text/event-stream", requests[1].headers["accept"])
        self.assertEqual("no-cache", requests[1].headers["cache-control"])
        self.assertEqual("Bearer internal-test-token", requests[1].headers["authorization"])
        self.assertEqual(None, requests[1].extensions["timeout"]["read"])
        self.assertIn(b"event: turn.completed", b"".join(chunks))

    async def test_monitor_turn_stream_failure_yields_safe_terminal_frame(self) -> None:
        def handler(request: httpx.Request) -> httpx.Response:
            raise httpx.ConnectError("private upstream host and token", request=request)

        self.client._client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
        chunks = [
            chunk
            async for chunk in self.client.stream_monitor_conversation_turn_run_events(
                "conversation-1",
                "turn-run-1",
                {"tenantId": "tenant-a", "requesterUserId": "admin-a"},
            )
        ]

        frame = b"".join(chunks)
        self.assertIn(b"event: turn.failed", frame)
        self.assertIn(b"upstream_unavailable", frame)
        self.assertIn(b'"conversationId":"conversation-1"', frame)
        self.assertNotIn(b"private upstream host", frame)
        self.assertNotIn(b"internal-test-token", frame)

    async def test_accepted_monitor_turn_preserves_upstream_timeout_event(self) -> None:
        def handler(request: httpx.Request) -> httpx.Response:
            if request.method == "POST":
                return httpx.Response(
                    202,
                    json={
                        "ok": True,
                        "turnRun": {
                            "turnRunId": "turn-run-1",
                            "conversationId": "conversation-1",
                            "status": "queued",
                        },
                    },
                )
            return httpx.Response(
                200,
                headers={"Content-Type": "text/event-stream; charset=utf-8"},
                content=(
                    b"id: turn-run-1:2\n"
                    b"event: turn.failed\n"
                    b'data: {"eventId":"turn-run-1:2","turnRunId":"turn-run-1",'
                    b'"conversationId":"conversation-1","type":"turn.failed",'
                    b'"payload":{"status":"failed","error":{"code":"timeout",'
                    b'"message":"provider execution exceeded the task deadline",'
                    b'"retryable":true}}}\n\n'
                ),
            )

        self.client._client = httpx.AsyncClient(transport=httpx.MockTransport(handler))

        result = await self.client.start_monitor_conversation_turn_run(
            "conversation-1",
            {
                "tenantId": "tenant-a",
                "requesterUserId": "admin-a",
                "question": "获取用户本机日志",
            },
        )
        chunks = [
            chunk
            async for chunk in self.client.stream_monitor_conversation_turn_run_events(
                "conversation-1",
                "turn-run-1",
                {"tenantId": "tenant-a", "requesterUserId": "admin-a"},
            )
        ]

        frame = b"".join(chunks)
        self.assertEqual("queued", result["turnRun"]["status"])
        self.assertIn(b"event: turn.failed", frame)
        self.assertIn(b'"code":"timeout"', frame)
        self.assertIn(b"provider execution exceeded the task deadline", frame)
        self.assertNotIn(b"upstream_unavailable", frame)

    async def test_monitor_turn_queue_full_preserves_429_with_safe_code(self) -> None:
        def handler(_request: httpx.Request) -> httpx.Response:
            return httpx.Response(429, json={"detail": "monitor_turn_queue_full"})

        self.client._client = httpx.AsyncClient(transport=httpx.MockTransport(handler))

        with self.assertRaises(HTTPException) as caught:
            await self.client.start_monitor_conversation_turn_run(
                "conversation-1", {"question": "检查"}
            )
        self.assertEqual(429, caught.exception.status_code)
        self.assertEqual("monitor_turn_queue_full", caught.exception.detail)

    async def test_error_log_export_authorization_uses_exact_internal_scope(self) -> None:
        requests: list[httpx.Request] = []

        def handler(request: httpx.Request) -> httpx.Response:
            requests.append(request)
            return httpx.Response(
                200,
                json={
                    "ok": True,
                    "export": {
                        "filename": "tos-error-log.log",
                        "content": "[error] failed\n",
                        "contentType": "text/plain; charset=utf-8",
                        "lineCount": 1,
                        "sha256": "a" * 64,
                        "expiresAt": "2026-08-30T10:00:00+00:00",
                        "sourceId": "electron.diagnostics",
                        "errorOnly": True,
                    },
                },
            )

        self.client._client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
        trusted_scope = {
            "tenantId": "tenant-a",
            "requesterUserId": "admin-a",
            "requesterName": "Admin A",
            "subjectUserId": "user-a",
        }
        result = await self.client.authorize_monitor_error_log_export(
            "request/1", trusted_scope
        )

        self.assertTrue(result["ok"])
        self.assertEqual(
            "/internal/v1/monitor/evidence-requests/request%2F1"
            ":authorize-error-log-export",
            requests[0].url.raw_path.decode("ascii"),
        )
        self.assertEqual("POST", requests[0].method)
        self.assertEqual("Bearer internal-test-token", requests[0].headers["authorization"])
        self.assertEqual(trusted_scope, json.loads(requests[0].content))
        self.assertEqual(60.0, requests[0].extensions["timeout"]["read"])
        self.assertEqual(60.0, requests[0].extensions["timeout"]["write"])

    async def test_error_log_export_rejections_use_safe_status_and_detail(self) -> None:
        upstream_statuses = iter([400, 422, 403, 404, 409, 410, 429, 500])

        def handler(_request: httpx.Request) -> httpx.Response:
            return httpx.Response(
                next(upstream_statuses),
                json={"detail": "private path C:/secret/token.log"},
            )

        self.client._client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
        expected_statuses = [400, 400, 403, 404, 409, 410, 503, 503]
        for expected_status in expected_statuses:
            with self.subTest(expected_status=expected_status):
                with self.assertRaises(HTTPException) as caught:
                    await self.client.authorize_monitor_error_log_export(
                        "request-1",
                        {
                            "tenantId": "tenant-a",
                            "requesterUserId": "admin-a",
                            "subjectUserId": "user-a",
                        },
                    )
                self.assertEqual(expected_status, caught.exception.status_code)
                self.assertNotIn("private path", caught.exception.detail)
                self.assertNotIn("secret", caught.exception.detail)

    async def test_log_file_export_authorization_uses_exact_internal_scope(self) -> None:
        requests: list[httpx.Request] = []

        def handler(request: httpx.Request) -> httpx.Response:
            requests.append(request)
            return httpx.Response(
                200,
                json={
                    "ok": True,
                    "export": {
                        "filename": "tos-log-file.log",
                        "content": "[redacted]\n",
                        "contentType": "text/plain; charset=utf-8",
                        "lineCount": 1,
                        "sizeBytes": 11,
                        "sha256": "a" * 64,
                        "expiresAt": "2099-08-30T10:00:00+00:00",
                        "sourceId": "automation.launcher",
                        "truncated": False,
                        "redacted": True,
                    },
                },
            )

        self.client._client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
        trusted_scope = {
            "tenantId": "tenant-a",
            "requesterUserId": "admin-a",
            "requesterName": "Admin A",
            "subjectUserId": "user-a",
        }
        result = await self.client.authorize_monitor_log_file_export(
            "request/1", trusted_scope
        )

        self.assertTrue(result["ok"])
        self.assertEqual(
            "/internal/v1/monitor/evidence-requests/request%2F1"
            ":authorize-log-file-export",
            requests[0].url.raw_path.decode("ascii"),
        )
        self.assertEqual("POST", requests[0].method)
        self.assertEqual("Bearer internal-test-token", requests[0].headers["authorization"])
        self.assertEqual(trusted_scope, json.loads(requests[0].content))

    async def test_log_file_export_rejections_use_safe_status_and_detail(self) -> None:
        upstream_statuses = iter([400, 422, 403, 404, 409, 410, 429, 500])

        def handler(_request: httpx.Request) -> httpx.Response:
            return httpx.Response(
                next(upstream_statuses),
                json={"detail": "private full log C:/secret/token.log"},
            )

        self.client._client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
        expected_statuses = [400, 400, 403, 404, 409, 410, 503, 503]
        for expected_status in expected_statuses:
            with self.subTest(expected_status=expected_status):
                with self.assertRaises(HTTPException) as caught:
                    await self.client.authorize_monitor_log_file_export(
                        "request-1",
                        {
                            "tenantId": "tenant-a",
                            "requesterUserId": "admin-a",
                            "subjectUserId": "user-a",
                        },
                    )
                self.assertEqual(expected_status, caught.exception.status_code)
                self.assertNotIn("private full log", caught.exception.detail)
                self.assertNotIn("secret", caught.exception.detail)

    async def test_assistant_request_is_scoped_to_the_selected_run(self) -> None:
        captured: dict[str, object] = {}

        def handler(request: httpx.Request) -> httpx.Response:
            captured["path"] = request.url.raw_path.decode("ascii")
            captured["body"] = request.content
            captured["read_timeout"] = request.extensions["timeout"]["read"]
            return httpx.Response(
                200,
                json={"answer": "selector changed", "evidenceReferences": ["event:failure"]},
            )

        self.client._client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
        result = await self.client.ask_assistant(
            "external system",
            "production/cn",
            "run 42",
            "为什么失败？",
        )

        self.assertEqual(
            captured["path"],
            "/internal/v1/runs/external%20system/production%2Fcn/run%2042/assistant:answer",
        )
        self.assertIn("为什么失败？".encode("utf-8"), captured["body"])
        self.assertEqual(result["evidenceReferences"], ["event:failure"])
        self.assertEqual(captured["read_timeout"], 40.0)

    async def test_assistant_timeout_reports_wait_timeout_instead_of_service_down(self) -> None:
        def handler(request: httpx.Request) -> httpx.Response:
            raise httpx.ReadTimeout("assistant still running", request=request)

        self.client._client = httpx.AsyncClient(transport=httpx.MockTransport(handler))

        with self.assertRaises(HTTPException) as captured:
            await self.client.ask_assistant("tos", "local", "run-42", "继续分析")

        self.assertEqual(captured.exception.status_code, 504)
        self.assertIn("等待超时", captured.exception.detail)
        self.assertNotIn("服务暂时不可用", captured.exception.detail)

    async def test_canonical_run_methods_use_exact_by_key_paths(self) -> None:
        requests: list[httpx.Request] = []

        def handler(request: httpx.Request) -> httpx.Response:
            requests.append(request)
            return httpx.Response(200, json={"ok": True})

        self.client._client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
        canonical_run_key = "a" * 64
        await self.client.get_run_by_key(canonical_run_key)
        await self.client.retry_analysis_by_key(canonical_run_key)
        await self.client.ask_assistant_by_key(canonical_run_key, "what failed?")

        self.assertEqual(
            [(request.method, request.url.path) for request in requests],
            [
                ("GET", f"/internal/v1/runs/by-key/{canonical_run_key}"),
                ("POST", f"/internal/v1/runs/by-key/{canonical_run_key}/analysis:retry"),
                ("POST", f"/internal/v1/runs/by-key/{canonical_run_key}/assistant:answer"),
            ],
        )
        self.assertIn(b"what failed?", requests[2].content)

    async def test_incident_methods_use_the_internal_incident_contract_paths(self) -> None:
        requests: list[httpx.Request] = []

        def handler(request: httpx.Request) -> httpx.Response:
            requests.append(request)
            if request.url.path.endswith("assistant:answer"):
                return httpx.Response(200, json={"ok": True, "answer": {"answer": "done"}})
            if request.url.path.endswith("analysis:retry"):
                return httpx.Response(200, json={"ok": True, "analysis": {"analysisId": "a-1"}})
            if request.url.path == "/internal/v1/incidents":
                return httpx.Response(200, json={"items": [], "total": 0})
            return httpx.Response(200, json={"ok": True, "incident": {}})

        self.client._client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
        fingerprint = "a" * 64
        await self.client.list_incidents({"severity": "error,fatal", "tenantId": "tenant-1"})
        await self.client.get_incident(
            "external system", "production/cn", "tenant", "tenant/1", fingerprint
        )
        await self.client.retry_incident_analysis(
            "external system", "production/cn", "tenant", "tenant/1", fingerprint
        )
        await self.client.ask_incident_assistant(
            "external system",
            "production/cn",
            "tenant",
            "tenant/1",
            fingerprint,
            "what happened?",
        )

        self.assertEqual(requests[0].url.path, "/internal/v1/incidents")
        self.assertEqual(requests[0].url.params["severity"], "error,fatal")
        self.assertEqual(requests[0].url.params["tenantId"], "tenant-1")
        prefix = (
            f"/internal/v1/incidents/external%20system/production%2Fcn/"
            f"tenant/tenant%2F1/{fingerprint}"
        )
        self.assertEqual(requests[1].url.raw_path.decode("ascii"), prefix)
        self.assertEqual(requests[2].url.raw_path.decode("ascii"), f"{prefix}/analysis:retry")
        self.assertEqual(requests[3].url.raw_path.decode("ascii"), f"{prefix}/assistant:answer")
        self.assertIn(b"what happened?", requests[3].content)

    async def test_model_config_methods_use_internal_token_and_exact_paths(self) -> None:
        requests: list[httpx.Request] = []

        def handler(request: httpx.Request) -> httpx.Response:
            requests.append(request)
            return httpx.Response(200, json={"provider": "rules", "hasApiKey": False})

        self.client._client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
        payload = {"provider": "rules", "clearApiKey": True}
        await self.client.get_model_config()
        await self.client.update_model_config(payload)
        await self.client.test_model_config(payload)

        self.assertEqual(
            [(request.method, request.url.path) for request in requests],
            [
                ("GET", "/internal/v1/model-config"),
                ("PUT", "/internal/v1/model-config"),
                ("POST", "/internal/v1/model-config:test"),
            ],
        )
        self.assertTrue(
            all(
                request.headers["authorization"] == "Bearer internal-test-token"
                for request in requests
            )
        )

    async def test_model_config_preserves_safe_validation_detail(self) -> None:
        def handler(_request: httpx.Request) -> httpx.Response:
            return httpx.Response(400, json={"detail": "Model API key was rejected"})

        self.client._client = httpx.AsyncClient(transport=httpx.MockTransport(handler))

        with self.assertRaises(HTTPException) as caught:
            await self.client.test_model_config({"provider": "openai-compatible"})
        self.assertEqual(400, caught.exception.status_code)
        self.assertEqual(
            "API 密钥被模型服务拒绝，请检查密钥是否正确或已失效。",
            caught.exception.detail,
        )

    async def test_knowledge_methods_use_scoped_internal_contract_paths(self) -> None:
        requests: list[httpx.Request] = []

        def handler(request: httpx.Request) -> httpx.Response:
            requests.append(request)
            return httpx.Response(200, json={"ok": True, "item": {}})

        self.client._client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
        scope = {
            "sourceSystem": "external system",
            "environment": "production/cn",
            "scopeKind": "tenant",
            "scopeId": "tenant/1",
        }
        await self.client.list_knowledge({**scope, "status": "candidate"})
        await self.client.search_knowledge({"scope": scope, "fingerprint": "a" * 64})
        await self.client.get_knowledge(scope, "knowledge/1")
        await self.client.review_knowledge(scope, "knowledge/1", {"expectedRevision": 1})
        await self.client.verify_knowledge(scope, "knowledge/1", {"expectedRevision": 2})
        await self.client.promote_knowledge(scope, "knowledge/1", {"expectedRevision": 3})
        await self.client.invalidate_knowledge(scope, "knowledge/1", {"expectedRevision": 4})

        item_prefix = (
            "/internal/v1/knowledge/external%20system/production%2Fcn/"
            "tenant/tenant%2F1/knowledge%2F1"
        )
        self.assertEqual(
            [request.url.raw_path.decode("ascii").split("?", 1)[0] for request in requests],
            [
                "/internal/v1/knowledge",
                "/internal/v1/knowledge/search",
                item_prefix,
                f"{item_prefix}/review",
                f"{item_prefix}/verify",
                f"{item_prefix}/promote",
                f"{item_prefix}/invalidate",
            ],
        )
        self.assertTrue(all(
            request.headers["authorization"] == "Bearer internal-test-token"
            for request in requests
        ))

    async def test_source_investigation_methods_use_internal_contract_only(self) -> None:
        requests: list[httpx.Request] = []

        def handler(request: httpx.Request) -> httpx.Response:
            requests.append(request)
            return httpx.Response(200, json={"ok": True, "job": {"jobId": "job/1"}})

        self.client._client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
        await self.client.list_source_investigations({"scopeKind": "tenant", "scopeId": "t/1"})
        await self.client.project_run_source_investigation("a" * 64, "analysis-1")
        await self.client.project_incident_source_investigation(
            source_system="tos",
            environment="production/cn",
            scope_kind="tenant",
            scope_id="t/1",
            fingerprint="b" * 64,
            analysis_id="analysis-2",
        )
        await self.client.get_source_investigation("job/1")
        await self.client.cancel_source_investigation("job/1")
        await self.client.retry_source_investigation("job/1")

        self.assertEqual(
            [request.url.raw_path.decode("ascii") for request in requests],
            [
                "/internal/v1/source-investigations?scopeKind=tenant&scopeId=t%2F1",
                f"/internal/v1/source-investigations:project-run?canonicalRunKey={'a' * 64}&analysisId=analysis-1",
                f"/internal/v1/source-investigations:project-incident?sourceSystem=tos&environment=production%2Fcn&scopeKind=tenant&scopeId=t%2F1&fingerprint={'b' * 64}&analysisId=analysis-2",
                "/internal/v1/source-investigations/job%2F1",
                "/internal/v1/source-investigations/job%2F1/cancel",
                "/internal/v1/source-investigations/job%2F1/retry",
            ],
        )
        self.assertTrue(all(
            request.headers["authorization"] == "Bearer internal-test-token"
            for request in requests
        ))

    async def test_source_agent_methods_replace_auth_and_use_public_agent_contract(self) -> None:
        requests: list[httpx.Request] = []

        def handler(request: httpx.Request) -> httpx.Response:
            requests.append(request)
            return httpx.Response(200, json={"ok": True})

        self.client._client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
        await self.client.register_source_agent({"agentId": "agent-1", "bindings": []})
        await self.client.poll_source_investigations_as_agent(
            {"agentId": "agent-1", "waitSeconds": 25}
        )
        await self.client.heartbeat_source_investigation_as_agent(
            "job/1", {"agentId": "agent-1", "leaseId": "lease-1"}
        )
        await self.client.complete_source_investigation_as_agent(
            "job/1", {"agentId": "agent-1", "leaseId": "lease-1", "outcome": "failed"}
        )

        self.assertEqual(
            [request.url.raw_path.decode("ascii") for request in requests],
            [
                "/v1/source-agents/register",
                "/v1/source-investigations/poll?agentId=agent-1&waitSeconds=25",
                "/v1/source-investigations/job%2F1/heartbeat",
                "/v1/source-investigations/job%2F1/complete",
            ],
        )
        self.assertTrue(all(
            request.headers["authorization"] == "Bearer source-agent-test-token"
            for request in requests
        ))
        self.assertEqual(35.0, requests[1].extensions["timeout"]["read"])

    async def test_source_agent_methods_forward_per_agent_credential(self) -> None:
        requests: list[httpx.Request] = []

        def handler(request: httpx.Request) -> httpx.Response:
            requests.append(request)
            return httpx.Response(200, json={"ok": True})

        self.client._client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
        credential = "lsa1.signed-agent-claims.signature"
        await self.client.register_source_agent(
            {"agentId": "agent-1", "bindings": []}, credential=credential
        )
        await self.client.poll_source_investigations_as_agent(
            {"agentId": "agent-1", "waitSeconds": 0}, credential=credential
        )
        await self.client.heartbeat_source_investigation_as_agent(
            "job-1",
            {"agentId": "agent-1", "leaseId": "lease-1"},
            credential=credential,
        )
        await self.client.complete_source_investigation_as_agent(
            "job-1",
            {"agentId": "agent-1", "leaseId": "lease-1", "outcome": "failed"},
            credential=credential,
        )

        self.assertEqual(4, len(requests))
        self.assertTrue(
            all(
                request.headers["authorization"] == f"Bearer {credential}"
                for request in requests
            )
        )

    async def test_evidence_helper_methods_use_ingest_contract_and_large_response_timeout(self) -> None:
        requests: list[httpx.Request] = []

        def handler(request: httpx.Request) -> httpx.Response:
            requests.append(request)
            if request.url.path.endswith("/poll"):
                return httpx.Response(200, json={"ok": True, "requests": []})
            return httpx.Response(200, json={"ok": True})

        self.client._client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
        await self.client.register_helper({"source": {"instanceId": "desktop-a"}})
        await self.client.poll_evidence_requests(
            {
                "sourceSystem": "tos",
                "environment": "local",
                "instanceId": "desktop-a",
                "waitSeconds": 25,
            }
        )
        await self.client.ingest_evidence_response(
            {"source": {"instanceId": "desktop-a"}, "response": {"requestId": "r-1"}}
        )

        self.assertEqual(
            [request.url.path for request in requests],
            [
                "/v1/helpers/register",
                "/v1/evidence-requests/poll",
                "/v1/evidence-responses",
            ],
        )
        self.assertEqual(requests[1].url.params["sourceSystem"], "tos")
        self.assertEqual(requests[1].url.params["waitSeconds"], "25")
        self.assertEqual(requests[1].extensions["timeout"]["read"], 35.0)
        self.assertEqual(requests[2].extensions["timeout"]["read"], 60.0)
        self.assertEqual(requests[2].extensions["timeout"]["write"], 60.0)
        self.assertTrue(
            all(
                request.headers["authorization"] == "Bearer ingest-test-token"
                for request in requests
            )
        )


if __name__ == "__main__":
    unittest.main()
